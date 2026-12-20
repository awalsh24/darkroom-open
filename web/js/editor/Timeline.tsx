// The timeline along the bottom of Edit: the toolbar, the ruler, a header per track (mute, hide) and the tracks. The
// mouse does what it does in CapCut: click the ruler to move the playhead, click a clip to select it, drag its edges to
// trim, drag it to move (onto another track, into the main track between clips, or above/below every track for a new
// one), drag on empty space to box-select.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { flushSync } from "react-dom";
import {
  FPS,
  addTrack,
  duration,
  end,
  fits,
  freeTrack,
  insertMain,
  isMain,
  itemById,
  itemsOn,
  kindOf,
  len,
  mainIndexAt,
  r3,
  reorderMain,
  snap,
  snapPoints,
  trackById,
  trimEdge,
  type EditItem,
  type Track,
} from "/shared/edit.js";
import {
  S,
  assetUrl,
  beginLive,
  canRedo,
  canUndo,
  change,
  clearPickers,
  commitLive,
  emit,
  redo,
  selected,
  undo,
  useEditor,
  useTime,
  useZoom,
} from "./model.js";
import { addText, cmd, setFitWidth, setZoom, tieSelected } from "./commands.js";
import * as pv from "./preview.js";
import { ZMAX, ZMIN, anchorScroll, wheelDelta, zoomBatcher, zoomStep } from "./zoom.js";
import { EditTlHandle } from "./tlSize.js";
import { IconButton } from "../ui/Button.js";
import { useFilm } from "../react/useFilm.js";
import { hasNewTake, roleOf, type SoundItem } from "./contract.js";

const ROW_H = { text: 30, video: 46, main: 64, audio: 40 };
const rowH = (tr: Track) => (tr.main ? ROW_H.main : ROW_H[tr.kind]);
const RULER_H = 24,
  TAIL = 8, // seconds of empty timeline after the end, room to drop things
  EDGE = 7, // pixels at a clip's ends that trim instead of move
  WAVE_SETTLE = 150; // ms of no zooming before waveforms are redrawn sharp at the new zoom

export const tc = (s: number) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60),
    x = s - m * 60;
  return `${m}:${x.toFixed(2).padStart(5, "0")}`;
};
const tcShort = (s: number) => {
  const m = Math.floor(s / 60),
    x = Math.round(s - m * 60);
  return `${m}:${String(x).padStart(2, "0")}`;
};
const frameRound = (T: number) => Math.round(T * FPS) / FPS;
const snapTol = () => 8 / S.pps;

// ---------- geometry (also used by drags from the library) ----------
let scrollEl: HTMLDivElement | null = null;
export function timeAt(clientX: number) {
  if (!scrollEl) return 0;
  const r = scrollEl.getBoundingClientRect();
  return Math.max(0, (clientX - r.left + scrollEl.scrollLeft) / S.pps);
}
function rowAt(clientY: number): HTMLElement | null {
  for (const row of scrollEl?.querySelectorAll<HTMLElement>(".ed-row") || []) {
    const r = row.getBoundingClientRect();
    if (clientY >= r.top && clientY < r.bottom) return row;
  }
  return null;
}
// Above every row (a new top track) or below every row (a new bottom track).
function edgeAt(clientY: number): "top" | "bottom" | null {
  const rows = [...(scrollEl?.querySelectorAll<HTMLElement>(".ed-row") || [])];
  if (!rows.length) return null;
  if (clientY < rows[0].getBoundingClientRect().top) return "top";
  if (clientY >= rows[rows.length - 1].getBoundingClientRect().bottom) return "bottom";
  return null;
}
const snapTime = (T: number, ignore: string[] = []) =>
  S.t?.settings.snap
    ? snap(
        T,
        snapPoints(S.t, -1, ignore).filter(p => p >= 0),
        snapTol(),
      )
    : T;
// Where a library card dropped at this point lands, or null when it isn't over the timeline.
export function dropAt(clientX: number, clientY: number) {
  const over = document.elementFromPoint(clientX, clientY);
  if (!over || !scrollEl || !scrollEl.contains(over)) return null;
  const row = rowAt(clientY);
  return { time: snapTime(timeAt(clientX)), track: row ? row.dataset.track || null : null };
}

// ---------- what a drag shows while it happens ----------
interface DragView {
  marker: { left: number; top: number; height: number } | null; // where a clip would go into the main track
  box: { left: number; top: number; width: number; height: number } | null; // box select
  shift: Record<string, { dx: number; dy: number }>; // items being moved, drawn offset from where they are
  tip: { x: number; y: number; text: string } | null;
}
const NO_DRAG: DragView = { marker: null, box: null, shift: {}, tip: null };

// ---------- pictures on the clips ----------
const thumbs = new Map<string, Promise<string>>();
function posterFor(file: string) {
  let p = thumbs.get(file);
  if (p) return p;
  p = new Promise<string>(res => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.src = assetUrl(file);
    v.addEventListener("loadeddata", () => (v.currentTime = Math.min(0.2, (v.duration || 1) / 2)), { once: true });
    v.addEventListener(
      "seeked",
      () => {
        const c = document.createElement("canvas");
        c.height = 90;
        c.width = Math.round(90 * (v.videoWidth / v.videoHeight || 1.78));
        try {
          c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
          res(c.toDataURL("image/jpeg", 0.7));
        } catch {
          res("");
        }
      },
      { once: true },
    );
    v.addEventListener("error", () => res(""), { once: true });
  });
  thumbs.set(file, p);
  return p;
}
export function usePoster(file: string | null | undefined, thumb: string | null | undefined, type: string) {
  const direct = type === "image" ? assetUrl(file) : thumb ? assetUrl(thumb) : "";
  const [made, setMade] = useState("");
  useEffect(() => {
    if (direct || type !== "video" || !file) return;
    let live = true;
    posterFor(file).then(u => live && setMade(u));
    return () => {
      live = false;
    };
  }, [direct, file, type]);
  return direct || made;
}

// Audio waveforms: decoded once per file, drawn for the slice each item uses.
const waves = new Map<string, Promise<{ peaks: Float32Array; rate: number } | null>>();
function peaksFor(file: string) {
  let p = waves.get(file);
  if (p) return p;
  p = (async () => {
    try {
      const buf = await (await fetch(assetUrl(file))).arrayBuffer();
      const audio = await new OfflineAudioContext(1, 2, 44100).decodeAudioData(buf);
      const rate = 100,
        ch = audio.getChannelData(0),
        n = Math.max(1, Math.ceil(audio.duration * rate)),
        per = Math.floor(ch.length / n) || 1,
        peaks = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let m = 0;
        for (let j = i * per, e = Math.min(ch.length, j + per); j < e; j += 4) m = Math.max(m, Math.abs(ch[j]));
        peaks[i] = m;
      }
      return { peaks, rate };
    } catch {
      return null;
    }
  })();
  waves.set(file, p);
  return p;
}
// While zooming, the waveform is stretched with the clip; it is drawn again at the new zoom once zooming stops.
function Wave({ it, pps: livePps }: { it: EditItem; pps: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [pps, setPps] = useState(livePps);
  useEffect(() => {
    if (livePps === pps) return;
    const id = setTimeout(() => setPps(livePps), WAVE_SETTLE);
    return () => clearTimeout(id);
  }, [livePps, pps]);
  useEffect(() => {
    let live = true;
    if (!it.file) return;
    peaksFor(it.file).then(data => {
      const el = ref.current;
      if (!live || !data || !el) return;
      const w = Math.min(16000, Math.max(2, Math.round(len(it) * pps))),
        h = el.parentElement?.clientHeight || 40;
      el.width = w;
      el.height = h;
      const c = el.getContext("2d")!;
      c.fillStyle = "rgba(255,255,255,0.5)";
      // Seconds per canvas pixel: the whole clip fills the canvas, which CSS stretches to the clip's width (the canvas
      // is capped, so on a long clip zoomed in one canvas pixel covers more than 1/pps).
      const sp = (it.speed || 1) * (len(it) / w);
      for (let x = 0; x < w; x++) {
        const a = it.in + x * sp,
          b = it.in + (x + 1) * sp;
        let m = 0;
        for (let i = Math.floor(a * data.rate); i <= Math.floor(b * data.rate) && i < data.peaks.length; i++)
          m = Math.max(m, data.peaks[i] || 0);
        const bh = Math.max(1, m * (h - 6) * (it.volume ?? 1));
        c.fillRect(x, (h - bh) / 2, 1, bh);
      }
    });
    return () => {
      live = false;
    };
  }, [it, pps]);
  return <canvas className="ed-wave" ref={ref} style={{ width: "100%" }} />;
}

// ---------- one clip ----------
interface ItemProps {
  it: EditItem;
  pps: number;
  sel: boolean;
  shift?: { dx: number; dy: number };
}
function Item({ it, pps, sel, shift }: ItemProps) {
  const pic = usePoster(it.file, it.thumb, it.type);
  const film = useFilm();
  const label = it.type === "text" ? (it.text?.content || "Text").split("\n")[0] : it.name;
  const w = Math.max(2, len(it) * pps);
  const x = it as SoundItem;
  const role =
    it.type === "audio" ? roleOf({ role: x.role, origin: S.lib.find(m => m.file === it.file)?.origin }) : null;
  const shot = it.shotId != null ? film.shots.find(s => String(s.id) === String(it.shotId)) : undefined;
  const newTake = isMain(S.t!, it) && hasNewTake(it, shot);
  return (
    <div
      className={[
        "ed-item",
        `k-${it.type}`,
        role ? `role-${role}` : "",
        sel ? "sel" : "",
        shift ? "dragging" : "",
        it.freeze != null ? "freeze" : "",
        x.orphan ? "orphan" : "",
        x.status === "rejected" ? "rejected" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-id={it.id}
      style={{
        left: it.start * pps,
        width: w,
        transform: shift ? `translate(${shift.dx}px, ${shift.dy}px)` : undefined,
      }}
    >
      {it.type === "audio" ? (
        <Wave it={it} pps={pps} />
      ) : it.type !== "text" ? (
        <div className="ed-thumbs" style={pic ? { backgroundImage: `url("${pic}")` } : undefined} />
      ) : null}
      {it.trans && (
        <i
          className={`ed-trans t-${it.trans.type}`}
          style={{ width: it.trans.dur * pps }}
          title={`${it.trans.type} in`}
        />
      )}
      {it.fadeIn > 0 && <i className="ed-fade in" style={{ width: it.fadeIn * pps }} />}
      {it.fadeOut > 0 && <i className="ed-fade out" style={{ width: it.fadeOut * pps }} />}
      {newTake && <i className="ed-newtake-dot" title="This shot has a newer approved take" />}
      {x.tie && (
        <i className="ed-tie-badge" title="Tied to a clip">
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
            <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
          </svg>
        </i>
      )}
      <span className="ed-label">
        {it.claudeDraft && (
          <i
            className="ed-draft-badge"
            title="A first take Claude placed here for you to edit or delete — not a final cut"
          >
            Claude&rsquo;s draft
          </i>
        )}
        {it.freeze != null ? "Freeze · " : ""}
        {(it.speed || 1) !== 1 ? `${r3(it.speed)}× ` : ""}
        {label}
      </span>
      <i className="ed-h l" />
      <i className="ed-h r" />
    </div>
  );
}

// No role labels on a track header, just the icon(s) that say what hide/mute does here: eye to hide the picture
// (video and text rows), speaker to mute the sound (video and audio rows) — a video row gets both, since a clip
// there can carry picture and embedded audio at once. The Main row gets neither, since it can't be hidden or muted.
const EyeIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
const SpeakerIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M11 5 6 9H2v6h4l5 4V5z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
  </svg>
);

function TrackHead({ tr }: { tr: Track }) {
  const flip = (key: "hidden" | "muted") =>
    change(t => {
      const x = trackById(t, tr.id)!;
      if (key === "hidden") x.hidden = !x.hidden;
      else x.muted = !x.muted;
    });
  const showHide = !tr.main && tr.kind !== "audio";
  const showMute = !tr.main && tr.kind !== "text";
  return (
    <div
      className={`ed-head ${tr.kind}${tr.main ? " is-main" : ""}${tr.muted || tr.hidden ? " off" : ""}`}
      style={{ height: rowH(tr) }}
    >
      {showHide && (
        <button
          type="button"
          className={`ed-tog${tr.hidden ? " on" : ""}`}
          onClick={() => flip("hidden")}
          aria-pressed={!!tr.hidden}
          aria-label={tr.hidden ? "Show this track" : "Hide this track"}
          title={tr.hidden ? "Hidden" : "Hide"}
        >
          <EyeIcon />
        </button>
      )}
      {showMute && (
        <button
          type="button"
          className={`ed-tog${tr.muted ? " on" : ""}`}
          onClick={() => flip("muted")}
          aria-pressed={!!tr.muted}
          aria-label={tr.muted ? "Unmute this track" : "Mute this track"}
          title={tr.muted ? "Muted" : "Mute"}
        >
          <SpeakerIcon />
        </button>
      )}
    </div>
  );
}

// A placeholder row: not a real Track, just display padding so a new or old timeline still shows at
// least MIN_PICTURE picture rows above Main and MIN_SOUND sound rows below it. Counts real tracks first - the
// server branch is the one that actually seeds or migrates them, this never writes one.
const MIN_PICTURE = 2,
  MIN_SOUND = 3;
function GhostHead({ kind }: { kind: "video" | "audio" }) {
  return (
    <div className={`ed-head ${kind} ghost`} style={{ height: rowH({ kind } as Track) }}>
      {kind === "audio" ? <SpeakerIcon /> : <EyeIcon />}
    </div>
  );
}
function GhostRow({ kind }: { kind: "video" | "audio" }) {
  return <div className={`ed-row ${kind} ghost`} style={{ height: rowH({ kind } as Track) }} />;
}

function Ruler({ width, pps }: { width: number; pps: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1,
      w = Math.min(32000, Math.ceil(width));
    cv.width = Math.min(32000, Math.ceil(w * dpr));
    cv.height = RULER_H * dpr;
    cv.style.width = `${w}px`;
    const c = cv.getContext("2d")!;
    c.scale(dpr, dpr);
    const css = getComputedStyle(cv);
    c.fillStyle = css.getPropertyValue("--surface-1") || "#0f0f0f";
    c.fillRect(0, 0, w, RULER_H);
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
    const major = steps.find(s => s * pps >= 70) || 60,
      minor =
        steps
          .filter(s => s < major)
          .reverse()
          .find(s => s * pps >= 10) || major;
    c.strokeStyle = css.getPropertyValue("--border-strong") || "#3d3d3d";
    c.fillStyle = css.getPropertyValue("--text-secondary") || "#a6a6a6";
    c.font = `11px ${css.getPropertyValue("--font") || "sans-serif"}`;
    c.lineWidth = 1;
    for (let s = 0; s * pps < w; s += minor) {
      const x = Math.round(s * pps) + 0.5,
        isMajor = Math.abs(s / major - Math.round(s / major)) < 1e-6;
      c.beginPath();
      c.moveTo(x, isMajor ? 10 : 17);
      c.lineTo(x, RULER_H);
      c.stroke();
      if (isMajor) c.fillText(major >= 1 ? tcShort(s) : `${s.toFixed(1)}s`, x + 3, 11);
    }
  }, [width, pps]);
  return <canvas className="ed-ruler" ref={ref} height={RULER_H} />;
}

function Playhead({ pps }: { pps: number }) {
  const time = useTime();
  // Keep the playhead in view while it plays.
  useEffect(() => {
    if (!S.playing || !scrollEl) return;
    const x = time * pps;
    if (x > scrollEl.scrollLeft + scrollEl.clientWidth - 40 || x < scrollEl.scrollLeft)
      scrollEl.scrollLeft = Math.max(0, x - 80);
  }, [time, pps]);
  return (
    <div className="ed-playhead" style={{ transform: `translateX(${time * pps}px)` }}>
      <i />
    </div>
  );
}

// ---------- the toolbar ----------
const toSlider = (pps: number) => Math.round((Math.log(pps / ZMIN) / Math.log(ZMAX / ZMIN)) * 100);
const fromSlider = (v: number) => ZMIN * Math.pow(ZMAX / ZMIN, v / 100);

function Toolbar() {
  const s = useEditor(),
    pps = useZoom(),
    sel = selected(),
    has = sel.length > 0,
    oneVideo = sel.length === 1 && sel[0].type === "video",
    canTie = sel.length === 2 && sel.some(i => i.type === "audio") && sel.some(i => isMain(s.t!, i));
  return (
    <div className="ed-tools" role="toolbar" aria-label="Timeline tools">
      <IconButton label="Undo (⌘Z)" onClick={undo} disabled={!canUndo()}>
        ↶
      </IconButton>
      <IconButton label="Redo (⇧⌘Z)" onClick={redo} disabled={!canRedo()}>
        ↷
      </IconButton>
      <span className="ed-sep" />
      <button type="button" className="ed-tool" onClick={() => cmd("split")} title="Split at the playhead (⌘B)">
        Split
      </button>
      <button type="button" className="ed-tool" onClick={() => cmd("trimLeft")} title="Delete left of the playhead (Q)">
        Trim left
      </button>
      <button
        type="button"
        className="ed-tool"
        onClick={() => cmd("trimRight")}
        title="Delete right of the playhead (W)"
      >
        Trim right
      </button>
      <button
        type="button"
        className="ed-tool"
        onClick={tieSelected}
        disabled={!canTie}
        title="Tie the selected sound to the selected clip (T)"
      >
        Tie
      </button>
      <button type="button" className="ed-tool" onClick={() => cmd("dup")} disabled={!has} title="Duplicate (⌘D)">
        Duplicate
      </button>
      <button
        type="button"
        className="ed-tool"
        onClick={() => cmd("freeze")}
        disabled={!oneVideo}
        title="Hold this frame for 2 seconds"
      >
        Freeze
      </button>
      <button type="button" className="ed-tool" onClick={() => addText()} title="Add text at the playhead">
        + Text
      </button>
      <span className="ed-grow" />
      <button
        type="button"
        className={`ed-tool${s.t?.settings.snap ? " on" : ""}`}
        aria-pressed={!!s.t?.settings.snap}
        onClick={() => cmd("snap")}
        title="Snapping (N)"
      >
        Snap
      </button>
      <button type="button" className="ed-tool" onClick={() => cmd("fit")} title="Fit the timeline to the window (⇧Z)">
        Fit
      </button>
      <input
        type="range"
        className="ed-zoom"
        min={0}
        max={100}
        value={toSlider(pps)}
        onChange={e => setZoom(fromSlider(Number(e.target.value)))}
        aria-label="Zoom the timeline"
      />
      <span className="ed-sep" />
      <button type="button" className="ed-tool danger" onClick={() => cmd("del")} disabled={!has} title="Delete (⌫)">
        Delete
      </button>
    </div>
  );
}

// ---------- the timeline ----------
export function Timeline() {
  const s = useEditor(),
    pps = useZoom(),
    t = s.t!,
    scroll = useRef<HTMLDivElement>(null),
    [view, setView] = useState<DragView>(NO_DRAG),
    [scrollW, setScrollW] = useState(1000);
  useLayoutEffect(() => {
    scrollEl = scroll.current;
    setFitWidth(() => scroll.current?.clientWidth || 1000);
    const ro = new ResizeObserver(() => setScrollW(scroll.current?.clientWidth || 1000));
    if (scroll.current) ro.observe(scroll.current);
    return () => {
      ro.disconnect();
      scrollEl = null;
    };
  }, []);
  const width = Math.max(scrollW, (duration(t) + TAIL) * pps);
  const contentRef = useRef<HTMLDivElement>(null);
  const tip = (ev: PointerEvent | null, text = "") =>
    setView(v => ({ ...v, tip: ev ? { x: ev.clientX + 12, y: ev.clientY - 28, text } : null }));

  // Listen on the window for the rest of a drag, so it keeps going outside the timeline.
  const follow = (mv: (ev: PointerEvent) => void, up: (ev: PointerEvent) => void) => {
    const m = (ev: PointerEvent) => mv(ev),
      u = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", m);
        window.removeEventListener("pointerup", u);
        window.removeEventListener("pointercancel", u);
        up(ev);
      };
    window.addEventListener("pointermove", m);
    window.addEventListener("pointerup", u);
    window.addEventListener("pointercancel", u);
  };

  function scrub(e: RPointerEvent) {
    const wasPlaying = S.playing;
    if (wasPlaying) pv.pause();
    const goTo = (x: number) => pv.seek(snapTime(timeAt(x)));
    goTo(e.clientX);
    follow(
      ev => goTo(ev.clientX),
      () => wasPlaying && pv.play(),
    );
  }

  function boxSelect(e: RPointerEvent) {
    clearPickers();
    const c0 = contentRef.current!.getBoundingClientRect(),
      x0 = e.clientX - c0.left,
      y0 = e.clientY - c0.top,
      keep = e.shiftKey ? new Set(S.sel) : new Set<string>();
    let moved = false;
    follow(
      ev => {
        const c = contentRef.current!.getBoundingClientRect(),
          x1 = ev.clientX - c.left,
          y1 = ev.clientY - c.top;
        if (!moved && Math.hypot(x1 - x0, y1 - y0) < 4) return;
        moved = true;
        const L = Math.min(x0, x1),
          T = Math.min(y0, y1),
          W = Math.abs(x1 - x0),
          H = Math.abs(y1 - y0);
        const sel = new Set(keep);
        for (const el of contentRef.current!.querySelectorAll<HTMLElement>(".ed-item")) {
          const r = el.getBoundingClientRect(),
            rl = r.left - c.left,
            rt = r.top - c.top;
          if (rl < L + W && rl + r.width > L && rt < T + H && rt + r.height > T) sel.add(el.dataset.id!);
        }
        S.sel = sel;
        setView(v => ({ ...v, box: { left: L, top: T, width: W, height: H } }));
        emit();
      },
      ev => {
        setView(NO_DRAG);
        if (!moved) {
          S.sel.clear();
          pv.seek(timeAt(ev.clientX));
        }
        emit();
      },
    );
  }

  function trimDrag(it: EditItem, edge: "left" | "right") {
    beginLive();
    const pts = snapPoints(t, S.time, [it.id]);
    follow(
      ev => {
        let T = timeAt(ev.clientX);
        if (S.t!.settings.snap) T = snap(T, pts, snapTol());
        trimEdge(S.t!, itemById(S.t!, it.id)!, edge, frameRound(T)); // cuts land on whole frames
        pv.refresh();
        emit();
        const x = itemById(S.t!, it.id)!;
        tip(ev, `${edge === "left" ? "In" : "Out"} ${tc(edge === "left" ? x.in : x.out)} · ${len(x).toFixed(2)}s`);
      },
      () => {
        tip(null);
        commitLive();
      },
    );
  }

  type Plan =
    | { kind: "main"; idx: number }
    | { kind: "newTrack"; start: number }
    | { kind: "move"; dt: number; track: string | null };
  function moveDrag(e: RPointerEvent, it: EditItem) {
    const ids = [...S.sel],
      x0 = e.clientX,
      y0 = e.clientY;
    const items = ids.map(id => itemById(t, id)!).filter(Boolean),
      starts = new Map(items.map(i => [i.id, i.start]));
    const grab = timeAt(e.clientX) - it.start,
      pts = snapPoints(t, S.time, ids),
      kind = kindOf(it.type);
    let moved = false,
      plan: Plan | null = null;
    follow(
      ev => {
        if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        moved = true;
        let start = timeAt(ev.clientX) - grab;
        if (S.t!.settings.snap) {
          const a = snap(start, pts, snapTol()),
            b = snap(start + len(it), pts, snapTol()) - len(it);
          start = Math.abs(a - start) <= Math.abs(b - start) ? a : b;
        }
        start = frameRound(Math.max(0, start));
        const dt = start - starts.get(it.id)!;
        const row = rowAt(ev.clientY),
          edge = edgeAt(ev.clientY);
        const rowTrack = row ? trackById(t, row.dataset.track!) : undefined;
        const target = ids.length === 1 && rowTrack && rowTrack.kind === kind ? rowTrack : null;
        let marker: DragView["marker"] = null;
        if (target && target.main) {
          const idx = mainIndexAt(t, timeAt(ev.clientX), [it.id]),
            list = itemsOn(t, target.id).filter(i => i.id !== it.id);
          const at = idx < list.length ? list[idx].start : list.length ? end(list[list.length - 1]) : 0;
          const rr = row!.getBoundingClientRect(),
            cr = contentRef.current!.getBoundingClientRect();
          marker = { left: at * S.pps - 1, top: rr.top - cr.top, height: rr.height };
          plan = { kind: "main", idx };
        } else if (ids.length === 1 && !target && edge && (kind !== "audio") === (edge === "top"))
          plan = { kind: "newTrack", start };
        else plan = { kind: "move", dt, track: target ? target.id : null };
        const shift: DragView["shift"] = {};
        for (const i of items)
          shift[i.id] = { dx: plan.kind === "main" ? 0 : dt * S.pps, dy: ids.length === 1 ? ev.clientY - y0 : 0 };
        setView({
          marker,
          box: null,
          shift,
          tip: {
            x: ev.clientX + 12,
            y: ev.clientY - 28,
            text: plan.kind === "main" ? "Insert here" : plan.kind === "newTrack" ? "New track" : tc(start),
          },
        });
      },
      () => {
        setView(NO_DRAG);
        if (!moved || !plan) return;
        const p = plan;
        change(tl => {
          const x = itemById(tl, it.id)!;
          if (p.kind === "main") {
            if (isMain(tl, x)) reorderMain(tl, [x.id], p.idx);
            else {
              tl.items = tl.items.filter(i => i.id !== x.id);
              insertMain(tl, x, p.idx);
            }
            return;
          }
          if (p.kind === "newTrack") {
            const wasMain = isMain(tl, x);
            x.track = addTrack(tl, kindOf(x.type), null);
            x.start = r3(p.start);
            x.trans = null;
            if (wasMain) reorderMain(tl, [], 0);
            return;
          }
          const mainIds = ids.filter(id => isMain(tl, itemById(tl, id)!));
          for (const id of ids) {
            const y = itemById(tl, id)!;
            if (isMain(tl, y)) continue;
            const ns = Math.max(0, r3(starts.get(id)! + p.dt)),
              want = p.track || y.track;
            y.start = ns;
            y.track = fits(tl, want, ns, len(y), ids) ? want : freeTrack(tl, kindOf(y.type), ns, len(y), ids, want);
          }
          // Main-track clips in the selection move sideways too, together with the rest: reordered as a block to
          // where the earliest-selected one of them was dropped (reorderMain keeps their own mutual order).
          if (mainIds.length && p.track == null) {
            const anchorId = mainIds.reduce((a, b) => (starts.get(a)! <= starts.get(b)! ? a : b)),
              anchor = itemById(tl, anchorId)!;
            reorderMain(tl, mainIds, mainIndexAt(tl, starts.get(anchorId)! + p.dt + len(anchor) / 2, mainIds));
          } else if (mainIds.length === 1 && p.track && !trackById(tl, p.track)!.main) {
            x.track = p.track;
            x.start = Math.max(0, r3(starts.get(x.id)! + p.dt));
            x.trans = null;
          }
        });
      },
    );
  }

  function onDown(e: RPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".ed-ruler") || target.closest(".ed-playhead")) return scrub(e);
    const el = target.closest<HTMLElement>(".ed-item");
    if (!el) return boxSelect(e);
    const it = itemById(t, el.dataset.id!);
    if (!it) return;
    const r = el.getBoundingClientRect(),
      edge = e.clientX - r.left < EDGE ? "left" : r.right - e.clientX < EDGE ? "right" : null;
    clearPickers();
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      if (S.sel.has(it.id)) S.sel.delete(it.id);
      else S.sel.add(it.id);
      emit();
      if (!S.sel.has(it.id)) return;
    } else if (!S.sel.has(it.id) || edge) {
      S.sel = new Set([it.id]);
      emit();
    }
    e.preventDefault();
    if (edge) return trimDrag(it, edge);
    moveDrag(e, it);
  }

  // Pinch or ⌘ + a swipe either way zooms around the pointer, like CapCut. The wheel events of one frame become one
  // zoom, and the scroll that keeps the pointer's spot fixed is set in that same frame, before it is painted. The
  // listener isn't passive (React's is), so the page doesn't zoom or scroll as well.
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const zoom = zoomBatcher((delta, clientX) => {
      const box = scroll.current;
      const next = zoomStep(S.pps, delta);
      if (!box || next === S.pps) return;
      const left = clientX - box.getBoundingClientRect().left,
        T = (left + box.scrollLeft) / S.pps;
      flushSync(() => setZoom(next)); // the new width is in the page before the scroll is set
      box.scrollLeft = anchorScroll(T, S.pps, left);
    });
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoom(wheelDelta(e), e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const ghostPictures = Math.max(0, MIN_PICTURE - t.tracks.filter(tr => tr.kind === "video" && !tr.main).length);
  const ghostSounds = Math.max(0, MIN_SOUND - t.tracks.filter(tr => tr.kind === "audio").length);
  return (
    <section className="ed-tl" aria-label="Timeline">
      <EditTlHandle />
      <Toolbar />
      <div className="ed-tl-body">
        <div className="ed-heads">
          <div className="ed-head-ruler" style={{ height: RULER_H }}>
            <span className="ed-dur">{tc(duration(t))}</span>
          </div>
          {Array.from({ length: ghostPictures }, (_, i) => (
            <GhostHead key={`gp${i}`} kind="video" />
          ))}
          {t.tracks.map(tr => (
            <TrackHead key={tr.id} tr={tr} />
          ))}
          {Array.from({ length: ghostSounds }, (_, i) => (
            <GhostHead key={`gs${i}`} kind="audio" />
          ))}
        </div>
        <div className="ed-scroll" ref={scroll} onPointerDown={onDown}>
          <div className="ed-content" ref={contentRef} style={{ width }}>
            <Ruler width={width} pps={pps} />
            <div className="ed-rows">
              {Array.from({ length: ghostPictures }, (_, i) => (
                <GhostRow key={`gp${i}`} kind="video" />
              ))}
              {t.tracks.map(tr => (
                <div
                  key={tr.id}
                  className={`ed-row ${tr.kind}${tr.main ? " is-main" : ""}${tr.muted || tr.hidden ? " off" : ""}`}
                  data-track={tr.id}
                  style={{ height: rowH(tr) }}
                >
                  {itemsOn(t, tr.id).map(it => (
                    <Item key={it.id} it={it} pps={pps} sel={s.sel.has(it.id)} shift={view.shift[it.id]} />
                  ))}
                </div>
              ))}
              {Array.from({ length: ghostSounds }, (_, i) => (
                <GhostRow key={`gs${i}`} kind="audio" />
              ))}
            </div>
            {view.marker && <div className="ed-insert" style={view.marker} />}
            {view.box && <div className="ed-marquee" style={view.box} />}
            <Playhead pps={pps} />
          </div>
        </div>
      </div>
      {view.tip && (
        <div className="ed-tip" style={{ left: view.tip.x, top: view.tip.y }}>
          {view.tip.text}
        </div>
      )}
    </section>
  );
}
