// The preview: plays the timeline on a canvas. Each clip and audio item has its own media element, kept in step with
// the playhead; pictures are drawn bottom track first, the same way the render stacks them, with the same transition
// curves (transAlpha, whiteAt), and text is drawn by the same function that makes the render's text pictures, so the
// preview and the export match.
import { S, emit, emitTime, assetUrl } from "./model.js";
import {
  len,
  end,
  duration,
  FPS,
  camAt,
  transAlpha,
  whiteAt,
  activeWordIndex,
  captionSegments,
  type EditItem,
  type Timeline,
} from "/shared/edit.js";

let canvas: HTMLCanvasElement | null = null,
  ctx: CanvasRenderingContext2D | null = null,
  box: HTMLElement | null = null,
  W = 1080,
  H = 1920;
// A media element's own .volume tops out at 1 (the browser enforces it), so a boost above 1x - the whole point of
// raising the Inspector's ceiling - needs a real Web Audio gain stage; lazily created on first use since an
// AudioContext must start from a user gesture (Play).
let audioCtx: AudioContext | null = null;
const audio = () => (audioCtx ??= new AudioContext());
const els = new Map<string, { el: HTMLMediaElement; file: string | null; gain: GainNode | null }>();
const imgs = new Map<string, HTMLImageElement>();
let raf = 0,
  playFrom = 0,
  playStart = 0;

const T = () => S.t as Timeline;

export function mount(c: HTMLCanvasElement, mediaBox: HTMLElement, frame: { w: number; h: number }) {
  W = frame.w;
  H = frame.h;
  canvas = c;
  box = mediaBox;
  // Drawn at half size: plenty for a preview, and cheap.
  canvas.width = Math.round(W / 2);
  canvas.height = Math.round(H / 2);
  ctx = canvas.getContext("2d");
  for (const { el } of els.values()) el.pause();
  els.clear();
  sync();
  draw();
}
export function unmount() {
  pause();
  for (const { el } of els.values()) {
    el.pause();
    el.remove();
  }
  els.clear();
  canvas = null;
  ctx = null;
  box = null;
}
const mounted = () => !!(canvas && canvas.isConnected);

// ---------- media elements ----------
function elementFor(it: EditItem) {
  if (it.type === "image" || it.type === "text" || !box) return null;
  const e = els.get(it.id);
  if (e && e.file === it.file) return e.el;
  if (e) {
    e.el.pause();
    e.el.remove();
  }
  const hasAudio = it.type === "audio" || !!it.hasAudio;
  const el = document.createElement(it.type === "audio" ? "audio" : "video") as HTMLMediaElement;
  el.preload = "auto";
  (el as HTMLVideoElement).playsInline = true;
  el.muted = it.type === "video" && !it.hasAudio;
  el.src = assetUrl(it.file);
  el.addEventListener("seeked", () => {
    if (!S.playing) draw();
  });
  el.addEventListener("loadeddata", () => {
    if (!S.playing) {
      sync();
      draw();
    }
  });
  box.appendChild(el);
  // Only an element with real audio needs the gain stage; routing a silent video through Web Audio for no reason
  // would just be one more thing that could go wrong. el.volume stays untouched (always its default, 1) from here
  // on - every volume and mute decision happens on the gain node instead, so the two can't fight each other.
  let gainNode: GainNode | null = null;
  if (hasAudio) {
    gainNode = audio().createGain();
    audio().createMediaElementSource(el).connect(gainNode).connect(audio().destination);
  }
  els.set(it.id, { el, file: it.file, gain: gainNode });
  return el;
}
function imageFor(file: string) {
  let im = imgs.get(file);
  if (!im) {
    im = new Image();
    im.src = assetUrl(file);
    im.onload = () => {
      if (!S.playing) draw();
    };
    imgs.set(file, im);
  }
  return im;
}

// Fade in/out as a 0..1 gain at timeline time T.
export function gain(it: EditItem, at: number) {
  const L = len(it),
    u = at - it.start;
  let g = 1;
  if (it.fadeIn > 0 && u < it.fadeIn) g = Math.min(g, Math.max(0, u / it.fadeIn));
  if (it.fadeOut > 0 && u > L - it.fadeOut) g = Math.min(g, Math.max(0, (L - u) / it.fadeOut));
  return g;
}
const srcTime = (it: EditItem, at: number) =>
  it.freeze != null ? it.freeze : it.in + (at - it.start) * (it.speed || 1);
const active = (it: EditItem, at: number) => at >= it.start - 1e-4 && at < end(it) - 1e-4;

// Keep every element where the playhead says it should be.
export function sync() {
  if (!S.t || !box) return;
  const at = S.time,
    live = new Set<string>();
  for (const it of T().items) {
    const el = elementFor(it);
    if (!el) continue;
    live.add(it.id);
    const on = active(it, at),
      want = srcTime(it, at),
      tr = T().tracks.find(x => x.id === it.track);
    if (on) {
      // Uncapped: ffmpeg's volume filter at export has no ceiling either, so a quiet ElevenLabs clip boosted to,
      // say, 4x sounds here exactly as loud as it will in the final render.
      const vol = (it.volume ?? 1) * gain(it, at);
      const gainNode = els.get(it.id)?.gain;
      if (gainNode) gainNode.gain.value = it.muted || tr?.muted || tr?.hidden ? 0 : vol;
      if (S.playing && it.freeze == null) {
        el.playbackRate = it.speed || 1;
        if (Math.abs(el.currentTime - want) > 0.25 && !el.seeking) el.currentTime = want;
        if (el.paused) el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - want) > 0.01 && !el.seeking) el.currentTime = want;
      }
    } else {
      if (!el.paused) el.pause();
      // Get the next clip ready so the cut is clean.
      if (at < it.start && at > it.start - 2 && Math.abs(el.currentTime - srcTime(it, it.start)) > 0.05 && !el.seeking)
        el.currentTime = srcTime(it, it.start);
    }
  }
  for (const [id, e] of els)
    if (!live.has(id)) {
      e.el.pause();
      e.el.remove();
      els.delete(id);
    }
}

// ---------- drawing ----------
export function draw() {
  if (!ctx || !canvas || !S.t) return;
  const cw = canvas.width,
    ch = canvas.height,
    at = S.time;
  // A clip still seeking to its frame: keep the last picture up (no black flash); "seeked" draws again.
  if (!S.playing && T().items.some(it => it.type === "video" && active(it, at) && els.get(it.id)?.el.seeking)) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cw, ch);
  ctx.setTransform(cw / W, 0, 0, ch / H, 0, 0);
  const hidden = new Set(
    T()
      .tracks.filter(x => x.hidden)
      .map(x => x.id),
  );
  for (const it of drawOrder()) {
    if (!active(it, at) || hidden.has(it.track)) continue;
    const a = (it.opacity ?? 1) * gain(it, at) * transAlpha(T(), it, at);
    if (a <= 0) continue;
    ctx.globalAlpha = a;
    if (it.type === "text") {
      drawText(ctx, it, W, H, at - it.start);
      continue;
    }
    const src = it.type === "image" ? imageFor(it.file as string) : els.get(it.id)?.el;
    if (!src) continue;
    const v = src as HTMLVideoElement & HTMLImageElement,
      sw = v.videoWidth || v.naturalWidth,
      sh = v.videoHeight || v.naturalHeight;
    if (!sw || !sh || (v.readyState !== undefined && v.readyState < 2)) continue;
    drawCover(ctx, src as CanvasImageSource, sw, sh, it, at);
  }
  const white = whiteAt(T(), at);
  if (white > 0) {
    ctx.globalAlpha = white;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
  }
  ctx.globalAlpha = 1;
}

// Bottom first: the main track, then each picture track above it, nearest first.
export function drawOrder() {
  const order = T()
    .tracks.filter(x => x.kind !== "audio")
    .map((x, i) => [x, i] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([x]) => x.id);
  return [...T().items]
    .filter(i => i.type !== "audio")
    .sort((a, b) => order.indexOf(a.track) - order.indexOf(b.track) || a.start - b.start);
}

// Same as the render: crop the source to the frame's shape (centred), then scale and offset it.
function drawCover(
  c: CanvasRenderingContext2D,
  src: CanvasImageSource,
  sw: number,
  sh: number,
  it: EditItem,
  at: number,
) {
  const fr = W / H,
    sr = sw / sh;
  let sx = 0,
    sy = 0,
    cw = sw,
    chh = sh;
  if (sr > fr) {
    cw = sh * fr;
    sx = (sw - cw) / 2;
  } else {
    chh = sw / fr;
    sy = (sh - chh) / 2;
  }
  const s = it.scale || 1,
    dw = W * s,
    dh = H * s;
  // A camera move: a smaller window inside that crop, moving across it.
  if (it.move) {
    const cam = camAt(it.move, (at - it.start) / Math.max(1e-6, len(it))),
      ww = cw / cam.zoom,
      wh = chh / cam.zoom;
    sx += ((cw - ww) * (1 + cam.x)) / 2;
    sy += ((chh - wh) * (1 + cam.y)) / 2;
    cw = ww;
    chh = wh;
  }
  c.drawImage(src, sx, sy, cw, chh, (W - dw) / 2 + (it.x || 0) * W, (H - dh) / 2 + (it.y || 0) * H, dw, dh);
}

export const FONTS = [
  { id: "Inter Variable", label: "Inter" },
  { id: "Impact", label: "Impact" },
  { id: "Arial Black", label: "Arial Black" },
  { id: "Georgia", label: "Georgia" },
  { id: "Courier New", label: "Typewriter" },
  { id: "Helvetica Neue", label: "Helvetica" },
];
export const textDefaults = () => ({
  content: "Your text",
  font: "Inter Variable",
  size: 0.05,
  color: "#ffffff",
  stroke: "#000000",
  strokeW: 0.12,
  bold: true,
  align: "center" as const,
  shadow: true,
  bg: "",
  highlight: "",
  highlightBg: "",
});

// Text at the item's position (x, y: offsets from the centre as a fraction of the frame). Shared with the render.
// at: seconds into the item's own timing (its local time: the timeline's current time minus it.start), so a
// caption with word timing (it.words) can draw its active word in the highlight color; null (or no words, or no
// highlight color set) draws every word in the plain color, same as a caption-free text item always has.
export function drawText(c: CanvasRenderingContext2D, it: EditItem, w: number, h: number, at: number | null = null) {
  const tx = { ...textDefaults(), ...(it.text || {}) };
  const px = Math.max(4, tx.size * h * (it.scale || 1));
  c.save();
  c.font = `${tx.bold ? 700 : 500} ${px}px "${tx.font}", "Inter Variable", Arial, sans-serif`;
  c.textBaseline = "middle";
  c.lineJoin = "round";
  // Long lines wrap inside the frame (86% of its width), like CapCut's text box.
  const lines = wrap(c, String(tx.content || ""), w * 0.86),
    lh = px * 1.18;
  const cx = w / 2 + (it.x || 0) * w,
    cy = h / 2 + (it.y || 0) * h;
  const top = cy - ((lines.length - 1) * lh) / 2;
  const widest = Math.max(...lines.map(l => c.measureText(l).width));
  const ax = tx.align === "left" ? cx - widest / 2 : tx.align === "right" ? cx + widest / 2 : cx;
  if (tx.bg) {
    c.fillStyle = tx.bg;
    const padX = px * 0.35,
      padY = px * 0.18;
    c.beginPath();
    c.roundRect(cx - widest / 2 - padX, top - lh / 2 - padY, widest + padX * 2, lh * lines.length + padY * 2, px * 0.2);
    c.fill();
  }
  // The word active at `at` (its index into it.words, flattened the same order wrap() re-splits lines back into,
  // since a line is always its words joined by a single space - see setCaptionWords, commands.ts).
  const activeIdx = at != null && tx.highlight ? activeWordIndex(it.words, at) : null;
  const spaceW = c.measureText(" ").width;
  c.textAlign = "left";
  let wordAt = 0;
  lines.forEach((line, i) => {
    const y = top + i * lh,
      words = line.split(/\s+/).filter(Boolean),
      lineW = c.measureText(line).width,
      startX = tx.align === "left" ? ax : tx.align === "right" ? ax - lineW : ax - lineW / 2;
    let x = startX;
    for (const word of words) {
      const active = activeIdx !== null && wordAt === activeIdx,
        wordW = c.measureText(word).width;
      if (active && tx.highlightBg) {
        c.fillStyle = tx.highlightBg;
        c.fillRect(x - px * 0.12, y - lh / 2 + px * 0.05, wordW + px * 0.24, lh - px * 0.1);
      }
      if (tx.shadow) {
        c.shadowColor = "rgba(0,0,0,0.55)";
        c.shadowBlur = px * 0.15;
        c.shadowOffsetY = px * 0.04;
      }
      if (tx.stroke && tx.strokeW > 0) {
        c.strokeStyle = tx.stroke;
        c.lineWidth = px * tx.strokeW;
        c.strokeText(word, x, y);
        c.shadowColor = "transparent";
      }
      c.fillStyle = active && tx.highlight ? tx.highlight : tx.color || "#fff";
      c.fillText(word, x, y);
      c.shadowColor = "transparent";
      x += wordW + spaceW;
      wordAt++;
    }
  });
  c.restore();
}
function wrap(c: CanvasRenderingContext2D, text: string, maxW: number) {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      const next = line ? `${line} ${word}` : word;
      if (line && c.measureText(next).width > maxW) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

// Full-size transparent PNGs of every text item, for the render: one per caption segment (captionSegments, shared/
// edit.ts) so a word-by-word highlight actually animates in the exported video, not just live in this preview -
// one picture each for "Hi" highlighted, the gap after it, "there" highlighted, and so on. A plain text item (no
// words, or no highlight color) is still exactly one segment covering its whole length, as it always was.
export interface TextRenderFrame {
  image: string;
  dur: number;
}
export async function textImages(): Promise<{ id: string; frames: TextRenderFrame[] }[]> {
  try {
    await document.fonts.ready;
  } catch {
    /* fonts not ready: draw anyway */
  }
  const out: { id: string; frames: TextRenderFrame[] }[] = [],
    cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const c = cv.getContext("2d") as CanvasRenderingContext2D;
  for (const it of T().items.filter(i => i.type === "text")) {
    const segs = it.text?.highlight ? captionSegments(it.words, len(it)) : [{ start: 0, dur: len(it), word: null }];
    const frames = segs.map(seg => {
      c.clearRect(0, 0, W, H);
      drawText(c, it, W, H, seg.start);
      return { image: cv.toDataURL("image/png"), dur: seg.dur };
    });
    out.push({ id: it.id, frames });
  }
  return out;
}

// ---------- the clock ----------
export function play() {
  if (!S.t) return;
  if (audioCtx?.state === "suspended") audioCtx.resume();
  const total = duration(T());
  if (S.time >= total - 0.02) S.time = 0;
  S.playing = true;
  playFrom = S.time;
  playStart = performance.now();
  sync();
  tick();
  emit();
}
export function pause() {
  if (!S.playing) return;
  S.playing = false;
  cancelAnimationFrame(raf);
  for (const { el } of els.values()) if (!el.paused) el.pause();
  sync();
  draw();
  emit();
  emitTime();
}
export const toggle = () => (S.playing ? pause() : play());
function tick() {
  if (!S.playing) return;
  if (!mounted()) {
    S.playing = false;
    for (const { el } of els.values()) el.pause();
    return;
  }
  const total = duration(T());
  S.time = playFrom + (performance.now() - playStart) / 1000;
  if (S.time >= total) {
    S.time = total;
    pause();
    return;
  }
  sync();
  draw();
  emitTime();
  raf = requestAnimationFrame(tick);
}
// Move the playhead (scrubbing, keys, clicks). It sits on whole frames.
export function seek(at: number) {
  if (!S.t) return;
  const total = duration(T());
  S.time = Math.max(0, Math.min(total, Math.round(at * FPS) / FPS));
  if (S.playing) {
    playFrom = S.time;
    playStart = performance.now();
  }
  sync();
  draw();
  emitTime();
}
export function refresh() {
  sync();
  if (!S.playing) draw();
}
