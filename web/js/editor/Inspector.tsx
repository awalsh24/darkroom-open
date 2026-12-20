// The right side of Edit: the selected clip's settings. Timing, speed, volume and fades; size, position and opacity for
// pictures; the transition into a main-track clip; the words and style of text. Sliders change the clip live and make
// one undo step per drag.
import { useState, type ReactNode } from "react";
import {
  CAM_MAX,
  CAM_PRESETS,
  MAX_VOLUME,
  MIN_LEN,
  TRANSITIONS,
  TRANS_MAX,
  clipLabel,
  isMain,
  itemById,
  itemsOn,
  len,
  normalizeEdit,
  r3,
  transLimit,
  type Cam,
  type CamMove,
  type EditItem,
  type TextStyle,
  type TransType,
} from "/shared/edit.js";
import { useFilm } from "../react/useFilm.js";
import { spokenLines } from "/shared/clips.js";
import { S, beginLive, cancelLive, change, commitLive, emit, selected, type Voice, useEditor } from "./model.js";
import {
  addFromLibrary,
  findVoices,
  pickVoiceFor,
  regenerateSound,
  requestFoley,
  requestSfx,
  sayLine,
  setTie,
  setTrans,
} from "./commands.js";
import * as pv from "./preview.js";
import { usePoster } from "./Timeline.js";
import { Button } from "../ui/Button.js";
import { deleteCaptionPreset, listCaptionPresets, saveCaptionPreset, styleOf } from "../components/captionPresets.js";
import { EditInsHandle } from "./panelSize.js";
import { hasNewTake, stripDirections, type SoundItem } from "./contract.js";
import { castRows, priceOfChars, speakerKey, voiceNameOf, type CastRow } from "./voicecast.js";
import { toast } from "../util.js";

// ---------- changing a field ----------
type Patch = (it: EditItem) => void;
let live = false;
function apply(id: string, fn: Patch) {
  if (live) {
    const it = S.t && itemById(S.t, id);
    if (!it) return;
    fn(it);
    normalizeEdit(S.t!);
    pv.refresh();
    emit();
    return;
  }
  change(t => {
    const it = itemById(t, id);
    if (!it) return false;
    fn(it);
  });
  pv.refresh();
}
const startLive = () => {
  if (live) return;
  live = true;
  beginLive();
};
const endLive = () => {
  if (!live) return;
  live = false;
  commitLive();
  pv.refresh();
};
// A drag that ends somewhere else (or the window losing focus) still finishes the undo step.
if (typeof window !== "undefined") {
  window.addEventListener("pointerup", endLive);
  window.addEventListener("blur", endLive);
}

interface NumProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onSet: (v: number) => void;
}
function Num({ label, value, min, max, step, unit = "", onSet }: NumProps) {
  const set = (raw: string) => {
    const v = Number(raw);
    if (Number.isFinite(v)) onSet(Math.max(min, Math.min(max, v)));
  };
  return (
    <label className="f ed-num">
      <span className="ed-num-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={startLive}
        onChange={e => set(e.target.value)}
        aria-label={label}
      />
      <span className="ed-num-val">
        {Number(r3(value).toFixed(2))}
        {unit}
      </span>
    </label>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="ed-sec">
    <legend>{title}</legend>
    {children}
  </fieldset>
);

// Picture and Camera move are collapsed by default (screenshot 4): most clips never touch them.
const CollapsibleSection = ({ title, children }: { title: string; children: ReactNode }) => {
  const [open, setOpen] = useState(false);
  return (
    <fieldset className="ed-sec ed-sec-fold">
      <legend>
        <button type="button" className="ed-sec-fold-btn" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          {title} <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        </button>
      </legend>
      {open && children}
    </fieldset>
  );
};

// ---------- the transition into a main-track clip ----------
// null when this is the first clip (nothing to transition from) - the caller skips the whole section then, rather
// than showing it empty with an explanation.
function TransitionField({ it }: { it: EditItem }) {
  const t = S.t!,
    list = itemsOn(t, it.track),
    prev = list[list.indexOf(it) - 1];
  if (!prev) return null;
  const limit = Math.min(TRANS_MAX, transLimit(prev, it));
  const type = it.trans?.type || "";
  const SHORT: Record<TransType, string> = { dissolve: "Dissolve", black: "Black", white: "White" };
  const options: [TransType | "", string][] = [
    ["", "None"],
    ...TRANSITIONS.map(([k]) => [k, SHORT[k]] as [TransType, string]),
  ];
  return (
    <Section title="Transition in">
      <div className="seg" role="radiogroup" aria-label="Transition in">
        {options.map(([k, n]) => (
          <button
            key={k || "none"}
            type="button"
            className={type === k ? "on" : ""}
            aria-pressed={type === k}
            onClick={() => setTrans(it.id, k ? { type: k, dur: it.trans?.dur || Math.min(0.5, limit) } : null)}
          >
            {n}
          </button>
        ))}
      </div>
      {it.trans && (
        <Num
          label="Length"
          value={it.trans.dur}
          min={0.1}
          max={Math.max(0.1, r3(limit))}
          step={0.05}
          unit="s"
          onSet={v => setTrans(it.id, { type: it.trans!.type, dur: v })}
        />
      )}
    </Section>
  );
}

// ---------- a camera move ----------
const same = (a: CamMove, b: CamMove) => JSON.stringify(a) === JSON.stringify(b);
function CamFields({ it }: { it: EditItem }) {
  const m = it.move,
    preset = m ? CAM_PRESETS.find(p => same(p[2], m))?.[0] || "custom" : "";
  const setMove = (next: CamMove | null) => apply(it.id, x => (x.move = next));
  const setEnd = (side: "from" | "to", patch: Partial<Cam>) =>
    apply(it.id, x => x.move && (x.move = { ...x.move, [side]: { ...x.move[side], ...patch } }));
  const end = (side: "from" | "to", label: string) =>
    m && (
      <div className="ed-cam-end">
        <span className="ed-num-label">{label}</span>
        <Num
          label="Zoom"
          value={m[side].zoom}
          min={1}
          max={CAM_MAX}
          step={0.01}
          unit="×"
          onSet={v => setEnd(side, { zoom: v })}
        />
        <Num label="Left / right" value={m[side].x} min={-1} max={1} step={0.01} onSet={v => setEnd(side, { x: v })} />
        <Num label="Up / down" value={m[side].y} min={-1} max={1} step={0.01} onSet={v => setEnd(side, { y: v })} />
      </div>
    );
  return (
    <CollapsibleSection title="Camera move">
      <div className="ed-row2">
        <label className="f">
          Move
          <select
            className="inp"
            value={preset}
            onChange={e => {
              const p = CAM_PRESETS.find(x => x[0] === e.target.value);
              if (e.target.value === "") setMove(null);
              else if (p) setMove({ ...p[2], ease: m ? m.ease : p[2].ease });
            }}
          >
            <option value="">None</option>
            {CAM_PRESETS.map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
            {preset === "custom" && <option value="custom">Custom</option>}
          </select>
        </label>
        <label className="f">
          Speed
          <select
            className="inp"
            value={m?.ease === false ? "0" : "1"}
            disabled={!m}
            onChange={e => m && setMove({ ...m, ease: e.target.value === "1" })}
          >
            <option value="1">Smooth</option>
            <option value="0">Steady</option>
          </select>
        </label>
      </div>
      {end("from", "Start")}
      {end("to", "End")}
    </CollapsibleSection>
  );
}

// ---------- text ----------
// A caption style saved for reuse on another film (feature: captions), the same kind of convenience as a camera
// move preset, just kept per browser (web/js/components/captionPresets.ts) rather than per film.
function CaptionStyleRow({ tx, setText }: { tx: TextStyle; setText: (patch: Partial<TextStyle>) => void }) {
  const [presets, setPresets] = useState(listCaptionPresets()),
    [naming, setNaming] = useState(false),
    [name, setName] = useState(""),
    [chosen, setChosen] = useState("");
  const save = () => {
    const p = saveCaptionPreset(name, styleOf(tx));
    setPresets(listCaptionPresets());
    setChosen(p.id);
    setNaming(false);
    setName("");
  };
  return (
    <div className="f ed-row2">
      <label className="f">
        Saved style
        <select
          className="inp"
          value={chosen}
          onChange={e => {
            setChosen(e.target.value);
            const p = presets.find(x => x.id === e.target.value);
            if (p) setText(p.style);
          }}
        >
          <option value="">Apply a saved style…</option>
          {presets.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {naming ? (
        <span className="f">
          Name it
          <span className="row-btns">
            <input
              className="inp"
              autoFocus
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => e.key === "Enter" && save()}
              placeholder="e.g. Bold yellow"
            />
            <Button onClick={save}>Save</Button>
          </span>
        </span>
      ) : (
        <span className="f">
          &nbsp;
          <span className="row-btns">
            <Button variant="ghost" onClick={() => setNaming(true)}>
              Save as style…
            </Button>
            {chosen && (
              <Button
                variant="ghost"
                className="danger"
                onClick={() => {
                  deleteCaptionPreset(chosen);
                  setPresets(listCaptionPresets());
                  setChosen("");
                }}
              >
                Delete
              </Button>
            )}
          </span>
        </span>
      )}
    </div>
  );
}

// A caption's words (it.words) carry their own timing, so editing the transcript freely would strand it. A typo
// fix (the word count stays the same) keeps the timing, word for word; anything that adds or removes a word drops
// it instead of guessing which new word should get which old timestamp - he can always re-transcribe.
function setCaptionText(it: EditItem, content: string) {
  const words = it.words,
    typed = content.split(/\s+/).filter(Boolean);
  apply(it.id, x => {
    x.text = { ...pv.textDefaults(), ...(x.text || {}), content };
    if (words && words.length === typed.length) x.words = words.map((w, i) => ({ ...w, text: typed[i] }));
    else if (words) delete x.words;
  });
}

function TextFields({ it }: { it: EditItem }) {
  const tx = { ...pv.textDefaults(), ...(it.text || {}) } as TextStyle;
  const setText = (patch: Partial<TextStyle>) => apply(it.id, x => (x.text = { ...tx, ...(x.text || {}), ...patch }));
  const isCaption = !!it.words?.length;
  return (
    <Section title={isCaption ? "Caption" : "Text"}>
      <label className="f">
        Words
        <textarea
          className="inp"
          rows={3}
          value={tx.content}
          onChange={e => (isCaption ? setCaptionText(it, e.target.value) : setText({ content: e.target.value }))}
        />
      </label>
      {isCaption && <CaptionStyleRow tx={tx} setText={setText} />}
      <div className="ed-row2">
        <label className="f">
          Font
          <select className="inp" value={tx.font} onChange={e => setText({ font: e.target.value })}>
            {pv.FONTS.map(f => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Weight
          <select className="inp" value={tx.bold ? "1" : "0"} onChange={e => setText({ bold: e.target.value === "1" })}>
            <option value="1">Bold</option>
            <option value="0">Regular</option>
          </select>
        </label>
      </div>
      <Num label="Size" value={tx.size} min={0.01} max={0.2} step={0.005} onSet={v => setText({ size: v })} />
      <div className="ed-row3">
        <label className="f">
          Color
          <input type="color" value={tx.color} onChange={e => setText({ color: e.target.value })} />
        </label>
        <label className="f">
          Outline
          <input type="color" value={tx.stroke || "#000000"} onChange={e => setText({ stroke: e.target.value })} />
        </label>
        <label className="f">
          Shadow
          <select
            className="inp"
            value={tx.shadow ? "1" : "0"}
            onChange={e => setText({ shadow: e.target.value === "1" })}
          >
            <option value="1">On</option>
            <option value="0">Off</option>
          </select>
        </label>
      </div>
      <Num
        label="Outline width"
        value={tx.strokeW}
        min={0}
        max={0.3}
        step={0.01}
        onSet={v => setText({ strokeW: v })}
      />
      {isCaption && (
        <div className="ed-row3">
          <label className="f">
            Highlight
            <input
              type="color"
              value={tx.highlight || "#ffe066"}
              onChange={e => setText({ highlight: e.target.value })}
            />
          </label>
          <label className="f">
            Highlight box
            <input
              type="color"
              value={tx.highlightBg || "#000000"}
              onChange={e => setText({ highlightBg: e.target.value })}
            />
          </label>
          <label className="check" style={{ alignSelf: "end" }}>
            <input
              type="checkbox"
              checked={!!tx.highlight}
              onChange={e => setText({ highlight: e.target.checked ? tx.highlight || "#ffe066" : "" })}
            />{" "}
            Highlight the active word
          </label>
        </div>
      )}
      <div className="ed-row3">
        <span className="f">
          Position
          <span className="seg" role="group" aria-label="Caption position">
            {(
              [
                ["Top", -0.78],
                ["Middle", 0],
                ["Bottom", 0.78],
              ] as const
            ).map(([label, y]) => (
              <button
                key={label}
                type="button"
                className={Math.abs((it.y ?? 0) - y) < 0.01 ? "on" : ""}
                onClick={() => apply(it.id, x => (x.y = y))}
              >
                {label}
              </button>
            ))}
          </span>
        </span>
      </div>
    </Section>
  );
}

// ---------- a newer take than the one placed here ----------
// Detected by comparing the item's file with the shot's current approved clip in the library (never by anything
// the item itself remembers, since a take doesn't record which frame or file it was placed from).
function NewTakeField({ it }: { it: EditItem }) {
  const film = useFilm();
  const shot = it.shotId != null ? film.shots.find(s => String(s.id) === String(it.shotId)) : undefined;
  const cur = usePoster(it.file, it.thumb, it.type);
  const next = usePoster(shot?.clip.file, null, "video");
  if (!hasNewTake(it, shot)) return null;
  const swap = () => {
    const newFile = shot!.clip.file!,
      newDur = shot!.clip.takes.find(tk => tk.file === newFile)?.seconds;
    change(t => {
      const x = itemById(t, it.id);
      if (!x) return false;
      x.file = newFile;
      x.thumb = null;
      if (newDur) {
        x.srcDur = newDur;
        x.out = Math.min(x.out, r3(newDur));
        if (x.out - x.in < MIN_LEN * (x.speed || 1)) x.in = Math.max(0, r3(x.out - MIN_LEN * (x.speed || 1)));
      }
    });
  };
  return (
    <Section title="New take">
      <div className="ed-row2">
        <div className="ed-newtake">
          <div className="ed-newtake-pic" style={cur ? { backgroundImage: `url("${cur}")` } : undefined} />
          <span className="note">Current</span>
        </div>
        <div className="ed-newtake">
          <div className="ed-newtake-pic is-new" style={next ? { backgroundImage: `url("${next}")` } : undefined} />
          <span className="note is-new">New take</span>
        </div>
      </div>
      <Button variant="primary" onClick={swap}>
        Swap in
      </Button>
    </Section>
  );
}

// ---------- a sound's prompt, regenerate, and what it's tied to ----------
function SoundPromptField({ it }: { it: EditItem }) {
  const x = it as SoundItem;
  const lib = S.lib.find(m => m.file === it.file);
  const prompt = x.prompt || lib?.text;
  const [busy, setBusy] = useState(false);
  if (!prompt) return null;
  const regen = async () => {
    setBusy(true);
    try {
      await regenerateSound(it.id);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Prompt">
      <p className="note ed-sound-prompt">{prompt}</p>
      <Button variant="ghost" onClick={regen} disabled={busy}>
        {busy ? <span className="spin" /> : "↻ Regenerate"}
      </Button>
    </Section>
  );
}

function TiedField({ it }: { it: EditItem }) {
  const x = it as SoundItem;
  const t = S.t!;
  if (!x.tie) return null;
  const clip = itemById(t, x.tie.to);
  return (
    <Section title="Tied to">
      <p className="note">{clip ? clipLabel(t, clip) : "A clip that's been deleted"}</p>
      <Button variant="ghost" onClick={() => setTie(it.id, null)}>
        Untie
      </Button>
    </Section>
  );
}

// ---------- one item ----------
function ItemFields({ it }: { it: EditItem }) {
  const t = S.t!,
    main = isMain(t, it),
    sp = it.speed || 1,
    L = len(it),
    maxLen = it.srcDur ? r3((it.srcDur - it.in) / sp) : 600,
    pic = it.type !== "audio",
    sound = it.type === "audio" || !!it.hasAudio;
  const set = (patch: Partial<EditItem>) => apply(it.id, x => Object.assign(x, patch));
  return (
    <>
      <div className="ed-insp-head">
        <b>{it.type === "text" ? "Text" : it.name || it.type}</b>
        <span className="note">
          {it.type === "image" ? "picture" : it.type}
          {main ? " · main track" : ""}
        </span>
      </div>
      {main && <NewTakeField it={it} />}
      {it.type === "audio" && <SoundPromptField it={it} />}
      {it.type === "text" && <TextFields it={it} />}
      <Section title="Timing">
        <div className="ed-row2">
          <label className="f">
            Starts at
            <input
              className="inp"
              type="number"
              step={0.05}
              min={0}
              value={r3(it.start)}
              disabled={main}
              title={main ? "Clips on the main track sit end to end: drag one to reorder" : undefined}
              onChange={e => Number.isFinite(+e.target.value) && set({ start: Math.max(0, r3(+e.target.value)) })}
            />
          </label>
          <label className="f">
            Length
            <input
              className="inp"
              type="number"
              step={0.05}
              min={0.1}
              max={maxLen}
              value={r3(L)}
              onChange={e => {
                const v = Math.max(0.1, Math.min(maxLen, +e.target.value || 0.1));
                apply(it.id, x => (x.out = r3(x.in + v * (x.speed || 1))));
              }}
            />
          </label>
        </div>
        {(it.type === "video" || it.type === "audio") && it.freeze == null && (
          <Num label="Speed" value={sp} min={0.25} max={4} step={0.05} unit="×" onSet={v => set({ speed: r3(v) })} />
        )}
        <Num
          label="Fade in"
          value={it.fadeIn || 0}
          min={0}
          max={Math.max(0.1, r3(L / 2))}
          step={0.05}
          unit="s"
          onSet={v => set({ fadeIn: v })}
        />
        <Num
          label="Fade out"
          value={it.fadeOut || 0}
          min={0}
          max={Math.max(0.1, r3(L / 2))}
          step={0.05}
          unit="s"
          onSet={v => set({ fadeOut: v })}
        />
      </Section>
      {main && <TransitionField it={it} />}
      {sound && (
        <Section title="Sound">
          {/* Headroom for a quiet ElevenLabs take that still isn't loud enough at 2x; both the preview (a real Web
              Audio gain stage, not the element's own .volume, which browsers cap at 1) and the export (ffmpeg's
              volume filter) apply this uncapped, so what plays here is what ships. */}
          <Num
            label="Volume"
            value={it.volume ?? 1}
            min={0}
            max={MAX_VOLUME}
            step={0.05}
            onSet={v => set({ volume: v })}
          />
          {it.type === "video" && (
            <label className="check">
              <input type="checkbox" checked={!!it.muted} onChange={e => set({ muted: e.target.checked })} /> Mute this
              clip
            </label>
          )}
        </Section>
      )}
      {it.type === "audio" && <TiedField it={it} />}
      {(it.type === "video" || it.type === "image") && <CamFields it={it} />}
      {pic && (
        <CollapsibleSection title="Picture">
          <Num
            label="Scale"
            value={it.scale ?? 1}
            min={it.type === "text" ? 0.2 : 0.1}
            max={3}
            step={0.01}
            unit="×"
            onSet={v => set({ scale: v })}
          />
          <Num label="Left / right" value={it.x || 0} min={-1} max={1} step={0.01} onSet={v => set({ x: v })} />
          <Num label="Up / down" value={it.y || 0} min={-1} max={1} step={0.01} onSet={v => set({ y: v })} />
          <Num label="Opacity" value={it.opacity ?? 1} min={0} max={1} step={0.01} onSet={v => set({ opacity: v })} />
        </CollapsibleSection>
      )}
    </>
  );
}

// ---------- casting a character (Voices tab) ----------
function VoicePickerPanel({ row }: { row: CastRow }) {
  const [q, setQ] = useState(""),
    [found, setFound] = useState<Voice[] | null>(null),
    [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    try {
      setFound((await findVoices(q)).library);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { error: true });
    }
    setBusy(false);
  };
  const pick = async (v: Voice) => {
    setBusy(true);
    try {
      await pickVoiceFor(row, v);
      S.pickingVoice = null;
      emit();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { error: true });
    }
    setBusy(false);
  };
  const voiceRow = (v: Voice) => (
    <li key={v.id} className="ed-voice">
      <span>
        <b>{v.name}</b>
        <span className="note">{v.about || (v.mine ? "In your account" : "Library voice")}</span>
      </span>
      {v.preview && (
        <button
          type="button"
          className="ed-tool"
          onClick={() => new Audio(v.preview!).play()}
          aria-label={`Hear ${v.name}`}
        >
          ▶
        </button>
      )}
      <Button onClick={() => pick(v)} disabled={busy}>
        Use
      </Button>
    </li>
  );
  return (
    <div className="ed-insp ed-picker">
      <div className="ed-insp-head">
        <b>{row.label}</b>
      </div>
      {S.myVoices.length > 0 && <ul className="ed-voices">{S.myVoices.map(voiceRow)}</ul>}
      <form
        className="ed-search"
        onSubmit={e => {
          e.preventDefault();
          search();
        }}
      >
        <input
          className="inp"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Search ElevenLabs' library: old man, villain, british…"
        />
        <Button type="submit" disabled={busy}>
          Search
        </Button>
      </form>
      {found &&
        (found.length ? (
          <ul className="ed-voices">{found.map(voiceRow)}</ul>
        ) : (
          <p className="note">No voices matched.</p>
        ))}
    </div>
  );
}

// ---------- a selected script line (Voices tab) ----------
function LinePanel({ target }: { target: { shotId: string | number; idx: number } }) {
  const film = useFilm(),
    s = useEditor();
  const shot = film.shots.find(x => String(x.id) === String(target.shotId));
  const lines = shot ? spokenLines(film, shot.vo) : [];
  const line = lines[target.idx];
  if (!shot || !line) return null;
  const text = stripDirections(line.text);
  const rows = castRows(film, s.lines);
  const row = line.charId ? rows.find(r => r.charId === line.charId) : rows.find(r => r.key === speakerKey(line));
  const voiceName = row ? voiceNameOf(film, s.t?.voices || {}, row) : null;
  const take = s.lib
    .filter(m => m.origin === "vo")
    .filter(m => m.text === text && String(m.shotId ?? "") === String(shot.id))
    .pop();
  const key = `${shot.id}-${target.idx}`;
  return (
    <div className="ed-insp">
      <div className="ed-insp-head">
        <b>{line.speaker}</b>
      </div>
      <p className="ed-sound-prompt">{text}</p>
      <div className="ed-line-act">
        {take && (
          <Button variant="ghost" onClick={() => addFromLibrary(take.id)}>
            + Add
          </Button>
        )}
        <Button onClick={() => row && sayLine(key, text, row, shot.id)} disabled={s.voiceBusy === key || !row}>
          {s.voiceBusy === key ? <span className="spin" /> : voiceName ? take ? "Again" : "Make" : "Choose voice"}
          <span className="cost">{priceOfChars(text.length)}</span>
        </Button>
      </div>
    </div>
  );
}

// ---------- a new sound (Sounds tab's + Add sound) ----------
function NewSoundPanel() {
  const [text, setText] = useState(""),
    [kind, setKind] = useState<"effect" | "room" | "foley">("effect"),
    [numSamples, setNumSamples] = useState(1),
    [busy, setBusy] = useState(false);
  // Foley's hint is optional (the model watches the clip itself for timing); effect and room still need real
  // text, since ElevenLabs' text-to-sound has no picture to go on.
  const canSubmit = kind === "foley" || !!text.trim();
  const submit = async () => {
    if (!canSubmit || busy) return;
    setBusy(true);
    try {
      if (kind === "foley") await requestFoley(text.trim(), numSamples);
      else await requestSfx(text.trim(), kind);
      S.addingSound = false;
      emit();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { error: true });
    }
    setBusy(false);
  };
  return (
    <div className="ed-insp">
      <div className="seg" role="radiogroup" aria-label="Kind">
        <button type="button" className={kind === "effect" ? "on" : ""} onClick={() => setKind("effect")}>
          Effect
        </button>
        <button type="button" className={kind === "room" ? "on" : ""} onClick={() => setKind("room")}>
          Room
        </button>
        <button type="button" className={kind === "foley" ? "on" : ""} onClick={() => setKind("foley")}>
          Foley
        </button>
      </div>
      <textarea
        className="inp"
        rows={4}
        value={text}
        autoFocus
        placeholder={kind === "foley" ? "Materials, optional: plush bear, wooden floor" : ""}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {kind === "foley" && (
        <label className="ed-foley-samples">
          Takes
          <select value={numSamples} onChange={e => setNumSamples(Number(e.target.value))}>
            {[1, 2, 3, 4].map(n => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      <Button variant="primary" onClick={submit} disabled={busy || !canSubmit}>
        {busy ? <span className="spin" /> : "Generate"}
      </Button>
      {kind === "foley" && (
        <p className="ed-foley-hint">
          Sends the clip under the playhead to a video-conditioned model. Every take lands muted - unmute the one you
          like.
        </p>
      )}
    </div>
  );
}

export function Inspector() {
  useEditor();
  const sel = selected();
  return (
    <aside className="ed-right" aria-label="Selected clip">
      <div className="ed-right-scroll">
        {S.addingSound ? (
          <NewSoundPanel />
        ) : S.pickingVoice ? (
          <VoicePickerPanel row={S.pickingVoice} />
        ) : S.pickingLine ? (
          <LinePanel target={S.pickingLine} />
        ) : sel.length === 0 ? (
          <div className="ed-insp-empty">
            <b>Nothing selected</b>
          </div>
        ) : sel.length > 1 ? (
          <div className="ed-insp">
            <b>{sel.length} items selected</b>
          </div>
        ) : (
          <div className="ed-insp">
            <ItemFields key={sel[0].id} it={sel[0]} />
          </div>
        )}
      </div>
      <EditInsHandle />
    </aside>
  );
}

export const cancelInspectorDrag = () => {
  if (live) {
    live = false;
    cancelLive();
  }
};
