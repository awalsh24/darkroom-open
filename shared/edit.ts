// The Edit step's timeline (Darkroom's own editor, in place of CapCut): pure rules shared by the page (editing), the
// server (saving, rendering) and the tests, so all three agree. Brought back from an earlier editor and extended:
// transitions between main-track clips, and undo/redo.
//
// A timeline is { version, tracks, items, media, settings }.
//   tracks: top to bottom as shown. Picture tracks (video overlays, text) sit above the main track, audio below it.
//           The main track is magnetic, like CapCut's: its clips always sit end to end from 0, so deleting or trimming
//           one closes the gap and moving one reorders. A transition makes a clip overlap the one before it.
//   items:  start = where it sits on the timeline (s). in/out = the part of the source used (s). Its length on the
//           timeline is (out - in) / speed. Images and text have no source length limit (srcDur null).

export const EDIT_VERSION = 2;
export const FPS = 30;
export const MIN_LEN = 0.1;
// A quiet ElevenLabs take can still be too quiet at 2x; both the preview (a real Web Audio gain stage, not the
// media element's own .volume, which browsers cap at 1) and the export (ffmpeg's volume filter) apply this
// uncapped, so this is the only real ceiling - one constant, so the Inspector's slider and this clamp can't drift
// apart the way the old two independent "2"s did.
export const MAX_VOLUME = 6;
// Two items closer than half a frame are touching, not overlapping.
export const EPS = 0.5 / 30;

export type ItemType = "video" | "image" | "audio" | "text";
export type TrackKind = "video" | "text" | "audio";
export type TransType = "dissolve" | "black" | "white";
export const TRANSITIONS: [TransType, string][] = [
  ["dissolve", "Cross dissolve"],
  ["black", "Dip to black"],
  ["white", "Dip to white"],
];
export const TRANS_MAX = 2;

export interface Transition {
  type: TransType;
  dur: number; // seconds the clip overlaps the one before it
}
export interface TextStyle {
  content: string;
  font: string;
  size: number;
  color: string;
  stroke: string;
  strokeW: number;
  bold: boolean;
  align: "left" | "center" | "right";
  shadow: boolean;
  bg: string;
  // Captions only (below): the word-by-word highlight color, "" for none even when the item has word timing, so a
  // transcribed caption can still be styled plain. highlightBg is an optional filled box under the active word.
  highlight: string;
  highlightBg: string;
}
// One word of a caption's timing (seconds from the item's own start, not the timeline): from a transcript
// (shared/edit.ts doesn't transcribe; server/providers/elevenlabs.ts's transcribe does) or typed in by hand. Kept on
// the item itself, never in a saved style preset (CAPTION_STYLE_FIELDS below) - timing belongs to this one caption,
// not to a look reused across films.
export interface CaptionWord {
  text: string;
  start: number;
  end: number;
}
// A caption style worth saving and reusing on another film (web/js's caption-presets store): every TextStyle field
// except the words it says and the per-item highlight color/box, which travel with the words, not the look. Font,
// size, color, position-ish fields (scale/x/y live on the item, not here, the same as any other text item's).
export const CAPTION_STYLE_FIELDS = [
  "font",
  "size",
  "color",
  "stroke",
  "strokeW",
  "bold",
  "align",
  "shadow",
  "bg",
  "highlight",
  "highlightBg",
] as const;
export type CaptionStyle = Pick<TextStyle, (typeof CAPTION_STYLE_FIELDS)[number]>;
// A camera move inside a clip or picture: a window that zooms and pans across it from the clip's start to its end
// (CapCut's keyframes, for the playbook's "Still + camera move"). zoom 1 is the whole frame, 2 shows half of it; x and y
// run from -1 (left / top edge) to 1 (right / bottom edge) of the room the zoom leaves.
export interface Cam {
  zoom: number;
  x: number;
  y: number;
}
export interface CamMove {
  from: Cam;
  to: Cam;
  ease: boolean; // eases in and out; off is a steady speed
}
export const CAM_MAX = 3;
export const CAM_PRESETS: [string, string, CamMove][] = [
  ["push", "Push in", { from: { zoom: 1, x: 0, y: 0 }, to: { zoom: 1.2, x: 0, y: 0 }, ease: true }],
  ["pull", "Pull out", { from: { zoom: 1.2, x: 0, y: 0 }, to: { zoom: 1, x: 0, y: 0 }, ease: true }],
  ["left", "Pan left", { from: { zoom: 1.15, x: 1, y: 0 }, to: { zoom: 1.15, x: -1, y: 0 }, ease: true }],
  ["right", "Pan right", { from: { zoom: 1.15, x: -1, y: 0 }, to: { zoom: 1.15, x: 1, y: 0 }, ease: true }],
  ["up", "Tilt up", { from: { zoom: 1.15, x: 0, y: 1 }, to: { zoom: 1.15, x: 0, y: -1 }, ease: true }],
  ["down", "Tilt down", { from: { zoom: 1.15, x: 0, y: -1 }, to: { zoom: 1.15, x: 0, y: 1 }, ease: true }],
];
// How far along the move is, 0 to 1, for p from 0 to 1 (smoothstep when easing). The render uses the same formula.
export const camEase = (p: number, ease: boolean) => {
  const q = Math.max(0, Math.min(1, p));
  return ease ? q * q * (3 - 2 * q) : q;
};
// Where the camera is at fraction p of the clip.
export function camAt(m: CamMove, p: number): Cam {
  const e = camEase(p, m.ease),
    mix = (a: number, b: number) => a + (b - a) * e;
  return { zoom: mix(m.from.zoom, m.to.zoom), x: mix(m.from.x, m.to.x), y: mix(m.from.y, m.to.y) };
}
const cleanCam = (c: Partial<Cam> | undefined): Cam => ({
  zoom: r3(clamp(Number(c?.zoom) || 1, 1, CAM_MAX)),
  x: r3(clamp(Number(c?.x) || 0, -1, 1)),
  y: r3(clamp(Number(c?.y) || 0, -1, 1)),
});

export interface EditItem {
  id: string;
  track: string;
  type: ItemType;
  file: string | null;
  name: string;
  start: number;
  in: number;
  out: number;
  speed: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  srcDur: number | null;
  hasAudio?: boolean;
  muted?: boolean;
  shotId?: string | number | null;
  thumb?: string | null;
  freeze?: number; // a held still of the source at this time (CapCut's Freeze)
  text?: Partial<TextStyle>;
  words?: CaptionWord[]; // a caption's word timing, auto-transcribed or typed by hand (text items); or, on an
  // audio item, real timing ElevenLabs gave back for a voiceover draft — for fit_audio and a future caption
  trans?: Transition | null; // into this clip from the one before it (main track only)
  move?: CamMove | null; // a camera move across it (pictures and clips)
  fromMain?: boolean; // clipboard only
  claudeDraft?: boolean; // placed by Claude (ElevenLabs voiceover/SFX), never the main track. It can be
  // edited or deleted like any other clip; this flag is only ever the "Claude's draft" badge, never a final cut.
  // ---------- sound ----------
  tie?: { to: string; offset: number } | null; // `to` is a main-track item id; `offset` is seconds from its start.
  orphan?: boolean; // its tied clip was deleted; the tie is cleared at the same time, never kept alongside this.
  role?: AudioRole; // what it is, replacing track name as the carrier of meaning.
  status?: SoundStatus; // Claude can set draft/rejected, never approved - approval is a person's call alone.
  flag?: string | null; // Claude's reason for flagging a sound it doubts, never an approval.
  prompt?: string; // the generation prompt, kept on the item so a later look or a rejection always has it.
  // A video clip slowed past the point where ffmpeg repeating frames would show as stutter gets real in-between
  // frames instead - the original is never replaced (`from` names it), only stood in for
  // at render time while `speed` still matches what it was generated for; a different speed needs a new one.
  interpolated?: { file: string; from: string; speed: number } | null;
}
// foley: a video-conditioned base layer, one per clip, tied the same way an effect is - distinct
// from "effect" so the mix (buildRenderArgs) and the sound pass can tell a generated base layer from a targeted
// one-shot even though both are generated sounds tied to a clip.
export type AudioRole = "voice" | "effect" | "room" | "music" | "foley";
export type SoundStatus = "draft" | "approved" | "rejected";
export const AUDIO_ROLES: AudioRole[] = ["voice", "effect", "room", "music", "foley"];
// Default item volume by role, at generation time only - not a render-time rule. A fresh effect,
// room or foley base starts at a level that already sits under dialogue, rather than the full-volume ceiling
// every role used to default to (the root cause of "every effect sat at volume 1, so creaks were far too
// loud"). It can still be moved with the same per-item volume control any clip has. Voice and music are
// untouched here: a line should never start quiet, and music already gets dynamic ducking instead of a lower
// static default.
export const DEFAULT_VOLUME: Record<AudioRole, number> = { voice: 1, effect: 0.8, room: 0.5, foley: 0.6, music: 1 };
export const SOUND_STATUSES: SoundStatus[] = ["draft", "approved", "rejected"];
export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  main?: boolean;
  keep?: boolean;
  muted?: boolean;
  hidden?: boolean;
}
export interface MediaEntry {
  id: string;
  type: ItemType;
  file: string;
  name: string;
  dur: number | null;
  hasAudio?: boolean;
  origin?: string;
  [key: string]: unknown;
}
export interface Timeline {
  version: number;
  rev?: number;
  tracks: Track[];
  items: EditItem[];
  media: MediaEntry[];
  settings: { snap: boolean };
}

export const kindOf = (type: ItemType): TrackKind => (type === "audio" ? "audio" : type === "text" ? "text" : "video");
export const r3 = (n: number) => Math.round(n * 1000) / 1000;
export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

// Frame<->second conversion at an MCP tool's boundary: internal storage stays in seconds
// everywhere (EditItem/Timeline, the web UI) - these are for the tool layer only. `fps` is whichever grid applies:
// the render-output grid (FPS=30, timeline positions) or a specific source file's own real fps (trim edges).
export const secondsToFrames = (seconds: number, fps: number) => Math.round(seconds * fps);
export const framesToSeconds = (frames: number, fps: number) => r3(frames / fps);

// Rounds a cut's source-time position to the nearest exact frame at `fps`, when given - so a cut Claude makes
// lands exactly on a source frame rather than an arbitrary sub-frame float. `fps` is optional and defaults to
// today's plain r3 rounding: the browser's own manual edits (which don't know a clip's real fps) and non-video
// items are completely unaffected - only a caller that resolves the item's real fps (editor.ts's applyOps, via
// ffprobe) opts into frame-exact snapping.
const snapSrc = (seconds: number, fps?: number): number => (fps ? r3(Math.round(seconds * fps) / fps) : r3(seconds));

export const len = (it: EditItem) => r3((it.out - it.in) / (it.speed || 1));
export const end = (it: EditItem) => r3(it.start + len(it));
export const mainTrack = (t: Timeline) => t.tracks.find(x => x.main) as Track;

// ---------- captions (word timing) ----------
// Sorted, inside the item, non-overlapping and non-empty - what a transcript or a hand-typed edit might not be.
function cleanWords(words: CaptionWord[], itemLen: number): CaptionWord[] {
  const sorted = words
    .filter(w => w && String(w.text || "").trim())
    .map(w => ({
      text: String(w.text).trim(),
      start: Math.max(0, r3(Number(w.start) || 0)),
      end: r3(Number(w.end) || 0),
    }))
    .sort((a, b) => a.start - b.start);
  let prevEnd = 0;
  return sorted.flatMap(w => {
    const start = Math.max(w.start, prevEnd),
      stop = Math.min(itemLen, Math.max(start + MIN_LEN, w.end));
    if (start >= itemLen || stop <= start) return [];
    prevEnd = stop;
    return [{ text: w.text, start: r3(start), end: r3(stop) }];
  });
}
// The word active at `at` seconds into the item (its own local time, not the timeline's), or null between words.
export function activeWordIndex(words: CaptionWord[] | undefined, at: number): number | null {
  const i = (words || []).findIndex(w => at >= w.start && at < w.end);
  return i < 0 ? null : i;
}
// The item's duration cut into segments by its word timing, each knowing which word (if any) is active throughout
// it - what the render draws one picture per segment for (server/services/editor.ts), since a still picture can't
// change mid-segment. Covers the whole item, gaps included, so segments always sum to exactly its length. A plain
// item (no words, or no highlight to show) is one segment: today's one-picture-per-text-item render, unchanged.
export interface CaptionSegment {
  start: number;
  dur: number;
  word: number | null; // index into `words`, or null for no word active
}
export function captionSegments(words: CaptionWord[] | undefined, itemLen: number): CaptionSegment[] {
  if (!words || !words.length) return [{ start: 0, dur: itemLen, word: null }];
  const points = [...new Set([0, itemLen, ...words.flatMap(w => [w.start, w.end])])]
    .filter(p => p >= 0 && p <= itemLen)
    .sort((a, b) => a - b);
  const out: CaptionSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i],
      dur = r3(points[i + 1] - start);
    if (dur <= 0) continue;
    out.push({ start, dur, word: activeWordIndex(words, start) });
  }
  return out.length ? out : [{ start: 0, dur: itemLen, word: null }];
}
export const trackById = (t: Timeline, id: string) => t.tracks.find(x => x.id === id);
export const itemById = (t: Timeline, id: string) => t.items.find(x => x.id === id);
export const itemsOn = (t: Timeline, trackId: string) =>
  t.items.filter(i => i.track === trackId).sort((a, b) => a.start - b.start);
export const isMain = (t: Timeline, it: EditItem) => {
  const m = mainTrack(t);
  return !!m && it.track === m.id;
};
export const duration = (t: Timeline) => r3(t.items.reduce((m, i) => Math.max(m, end(i)), 0));

// The position the way a human reads the timeline left to right (Claude's get_edit/edit_timeline): a
// main-track item is "clip N", numbered 1..N by position, since the main track is the one thing everyone already
// orders by eye. Nothing else has a single global number — a voiceover, sound effect, text or music item is named
// by its track and its own name, with the nearest main-track clip at or before it, if the main track isn't empty.
export function clipLabel(t: Timeline, it: EditItem): string {
  const m = mainTrack(t);
  if (m && it.track === m.id) return `clip ${itemsOn(t, m.id).indexOf(it) + 1}`;
  const tr = trackById(t, it.track);
  const name = `${tr ? tr.name : "?"}: "${it.name}"`;
  if (!m) return name;
  const mainList = itemsOn(t, m.id);
  const under = [...mainList].filter(mi => mi.start <= it.start + EPS).pop();
  return under ? `${name} (under clip ${mainList.indexOf(under) + 1})` : name;
}

// A copy of the timeline cropped to [from, to), shifted so that content lands at 0..(to-from) — for a render
// check (render_frame/render_frames/render_clip) of just that stretch, through the same
// buildRenderArgs every export uses, instead of a second render path to keep in sync. An item's `in`/`out` move
// by exactly what's cropped off each end, so `len` (out-in)/speed comes out as the clipped span's own length
// regardless of the item's type — a transition or fade that reached in from outside the window no longer makes
// sense cropped, so it's dropped rather than rendered half-finished.
export function windowTimeline(t: Timeline, from: number, to: number): Timeline {
  const items = t.items
    .filter(it => end(it) > from + EPS && it.start < to - EPS)
    .map(it => {
      const s = it.speed || 1,
        clippedStart = Math.max(it.start, from),
        clippedEnd = Math.min(end(it), to),
        croppedLeft = clippedStart > it.start + EPS,
        croppedRight = clippedEnd < end(it) - EPS;
      return {
        ...it,
        start: r3(clippedStart - from),
        in: r3(it.in + (clippedStart - it.start) * s),
        out: r3(it.out - (end(it) - clippedEnd) * s),
        trans: croppedLeft ? null : it.trans,
        fadeIn: croppedLeft ? 0 : it.fadeIn,
        fadeOut: croppedRight ? 0 : it.fadeOut,
      };
    });
  return { ...t, items };
}

// The compact, cheap-to-read form of the timeline (get_edit's default reply): one line per item, main-track
// clips first in position order, then every other track's items by start time. Cheap because this is what gets
// re-sent on every read — the full Timeline (get_edit's `detail: true`) can run to thousands of tokens on a long
// film.
//
// Two frame grids exist, and every frame number here says which one, in the text itself -
// "tl fN" (the render-output grid, FPS=30 - where something sits in the finished export) or "src fN" (a specific
// clip's own real frame grid, `fpsOf(it)`, resolved by the caller via ffprobe - this file never touches the
// filesystem) - never a bare "fN" that could be either. `fpsOf` is optional so a caller with no fps to give (or a
// non-video item) still gets readable seconds-based trim text rather than a wrong frame count.
export function timelineView(t: Timeline, fpsOf: (it: EditItem) => number | null = () => null): string[] {
  const describe = (it: EditItem) => {
    const bits = [`tl f${secondsToFrames(it.start, FPS)}–f${secondsToFrames(end(it), FPS)}`];
    if (it.srcDur != null && (it.in > 0 || r3(it.out) < r3(it.srcDur))) {
      const sfps = fpsOf(it);
      bits.push(
        sfps
          ? `trimmed src f${secondsToFrames(it.in, sfps)}–f${secondsToFrames(it.out, sfps)} of src f${secondsToFrames(it.srcDur, sfps)} (${sfps}fps)`
          : `trimmed ${it.in}–${r3(it.out)}s of ${r3(it.srcDur)}s`,
      );
    }
    if (Math.abs(it.speed - 1) > 1e-3) bits.push(`${it.speed}x`);
    if (it.type === "audio" && Math.abs(it.volume - 1) > 1e-3) bits.push(`vol ${it.volume}`);
    if (it.trans) bits.push(`${it.trans.type} in, tl f${secondsToFrames(it.trans.dur, FPS)}`);
    if (it.claudeDraft) bits.push("Claude's draft");
    return bits.join(", ");
  };
  const lines: string[] = [];
  const m = mainTrack(t);
  if (m)
    for (const it of itemsOn(t, m.id)) lines.push(`${clipLabel(t, it)} (id ${it.id}): "${it.name}", ${describe(it)}`);
  for (const tr of t.tracks) {
    if (tr.main) continue;
    for (const it of itemsOn(t, tr.id)) lines.push(`${clipLabel(t, it)} (id ${it.id}): ${describe(it)}`);
  }
  return lines;
}

export function newId(t: Timeline, prefix = "i") {
  const used = new Set([...t.items.map(i => i.id), ...t.tracks.map(x => x.id), ...(t.media || []).map(m => m.id)]);
  let n = used.size + 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

// ---------- transitions ----------
// The longest transition into `it`: half of each of the two clips it joins, and never more than TRANS_MAX.
export const transLimit = (prev: EditItem, it: EditItem) => r3(Math.min(TRANS_MAX, len(prev) / 2, len(it) / 2));

// Every item tied to `toId` shifts by `delta` - sound that follows its clip, moved exactly as far as
// the clip itself just moved, never recomputed from the stored offset (that would snap back an item someone just
// dragged on purpose). A no-op delta is still safe to call.
function shiftTied(t: Timeline, toId: string, delta: number) {
  if (!delta) return;
  for (const it of t.items) if (it.tie && it.tie.to === toId) it.start = r3(it.start + delta);
}

// The main track's clips end to end from 0, in their current order; a clip with a transition overlaps the one before.
export function rippleMain(t: Timeline) {
  const m = mainTrack(t);
  if (!m) return;
  let x = 0,
    prev: EditItem | null = null;
  for (const it of itemsOn(t, m.id)) {
    if (!prev) it.trans = null;
    else if (it.trans) {
      const dur = Math.min(it.trans.dur, transLimit(prev, it));
      it.trans = dur >= MIN_LEN ? { type: it.trans.type, dur: r3(dur) } : null;
    }
    const was = it.start;
    it.start = r3(Math.max(0, x - (it.trans ? it.trans.dur : 0)));
    shiftTied(t, it.id, it.start - was);
    x = end(it);
    prev = it;
  }
}

// How visible a main-track clip is at time T because of transitions (0..1): fading in from the clip before it, or
// out into the one after it. Cross dissolve fades the new clip in over the old one; a dip fades the old one out over
// the first half and the new one in over the second.
export function transAlpha(t: Timeline, it: EditItem, T: number) {
  if (!isMain(t, it)) return 1;
  let a = 1;
  if (it.trans) {
    const u = T - it.start,
      d = it.trans.dur;
    if (u < d) a *= it.trans.type === "dissolve" ? clamp(u / d, 0, 1) : clamp((2 * u) / d - 1, 0, 1);
  }
  const next = nextOnMain(t, it);
  if (next && next.trans && next.trans.type !== "dissolve") {
    const u = T - next.start,
      d = next.trans.dur;
    if (u >= 0) a *= clamp(1 - (2 * u) / d, 0, 1);
  }
  return a;
}
// A dip to white's white (0..1) at time T.
export function whiteAt(t: Timeline, T: number) {
  for (const it of itemsOn(t, mainTrack(t).id)) {
    if (!it.trans || it.trans.type !== "white") continue;
    const u = T - it.start,
      d = it.trans.dur;
    if (u >= 0 && u < d) return clamp(1 - Math.abs((2 * u) / d - 1), 0, 1);
  }
  return 0;
}
export function nextOnMain(t: Timeline, it: EditItem) {
  const list = itemsOn(t, it.track);
  return list[list.indexOf(it) + 1] || null;
}

// ---------- the rules, after every change ----------
// Bounds, minimum length, one main track, picture tracks above it and audio below, no overlaps off the main track,
// the main track rippled.
export function normalizeEdit(t: Timeline): Timeline {
  t.version = EDIT_VERSION;
  t.tracks = (t.tracks || []).filter(x => x && x.id && ["video", "text", "audio"].includes(x.kind));
  if (!t.tracks.some(x => x.main)) t.tracks.unshift({ id: "v1", kind: "video", name: "Main", main: true });
  t.tracks.forEach(x => {
    if (x.main) x.kind = "video";
  });
  t.tracks
    .filter(x => x.main)
    .slice(1)
    .forEach(x => {
      delete x.main;
    });
  const main = mainTrack(t);
  t.tracks = [
    ...t.tracks.filter(x => x !== main && x.kind !== "audio"),
    main,
    ...t.tracks.filter(x => x.kind === "audio"),
  ];
  t.items = (t.items || []).filter(i => i && trackById(t, i.track) && trackById(t, i.track)!.kind === kindOf(i.type));
  for (const it of t.items) {
    it.speed = clamp(Number(it.speed) || 1, 0.25, 4);
    it.in = Math.max(0, r3(Number(it.in) || 0));
    const max = it.srcDur ? r3(it.srcDur) : Infinity;
    it.out = r3(Math.min(max, Math.max(it.in + MIN_LEN * it.speed, Number(it.out) || it.in + 3)));
    if (it.out - it.in < MIN_LEN * it.speed) it.in = r3(Math.max(0, it.out - MIN_LEN * it.speed));
    it.start = Math.max(0, r3(Number(it.start) || 0));
    it.volume = clamp(it.volume == null ? 1 : Number(it.volume), 0, MAX_VOLUME);
    it.opacity = clamp(it.opacity == null ? 1 : Number(it.opacity), 0, 1);
    it.scale = clamp(it.scale == null ? 1 : Number(it.scale), 0.05, 5);
    it.x = Number(it.x) || 0;
    it.y = Number(it.y) || 0;
    it.fadeIn = clamp(Number(it.fadeIn) || 0, 0, len(it) / 2);
    it.fadeOut = clamp(Number(it.fadeOut) || 0, 0, len(it) / 2);
    if (it.move && (it.type === "video" || it.type === "image"))
      it.move = { from: cleanCam(it.move.from), to: cleanCam(it.move.to), ease: it.move.ease !== false };
    else delete it.move;
    // A derived interpolated file only means something while it still matches what it was
    // made from and the speed it was made for - the moment either changes, it's stale, not just outdated.
    if (
      it.interpolated &&
      (it.type !== "video" || it.interpolated.from !== it.file || it.interpolated.speed !== it.speed)
    )
      it.interpolated = null;
    // Claude's drafts are audio clips only, and never the main track: the authoritative check, so no
    // caller — today's MCP tools, a future UI drag, a future tool — can mark anything else as Claude's.
    if (it.claudeDraft && (it.type !== "audio" || isMain(t, it))) delete it.claudeDraft;
    // Word timing: captions (text items, typed or transcribed) and an audio item ElevenLabs' with-timestamps
    // gave real timing for — nothing else, since words mean something specific in both places and
    // would just be stale data anywhere else.
    if (it.words && it.type !== "text" && it.type !== "audio") delete it.words;
    else if (it.words) it.words = cleanWords(it.words, len(it));
    if (it.trans && (!isMain(t, it) || !TRANSITIONS.some(([k]) => k === it.trans!.type))) it.trans = null;
    else if (it.trans) it.trans = { type: it.trans.type, dur: clamp(Number(it.trans.dur) || 0.5, MIN_LEN, TRANS_MAX) };
    // Sound: role, status, flag, prompt and the tie mean something specific on an audio item only.
    if (it.type !== "audio") {
      delete it.role;
      delete it.status;
      delete it.flag;
      delete it.prompt;
      delete it.tie;
      delete it.orphan;
      continue;
    }
    if (it.role && !AUDIO_ROLES.includes(it.role)) delete it.role;
    if (it.status && !SOUND_STATUSES.includes(it.status)) delete it.status;
    if (it.flag != null) it.flag = String(it.flag);
    // A tie only means something if the clip it names is still really on the main track.
    if (it.tie) {
      const to = t.items.find(x => x.id === it.tie!.to);
      it.tie = to && isMain(t, to) ? { to: to.id, offset: Number(it.tie.offset) || 0 } : null;
    }
  }
  rippleMain(t);
  // Overlaps off the main track: the later item moves to a free track of its kind (a new one if needed).
  for (const tr of [...t.tracks]) {
    if (tr.main) continue;
    let lastEnd = -1;
    for (const it of itemsOn(t, tr.id)) {
      if (it.start < lastEnd - EPS) it.track = freeTrack(t, tr.kind, it.start, len(it), [it.id], tr.id);
      else {
        if (it.start < lastEnd) it.start = r3(lastEnd);
        lastEnd = end(it);
      }
    }
  }
  t.tracks = t.tracks.filter(x => x.main || t.items.some(i => i.track === x.id) || x.keep);
  t.settings = { ...(t.settings || {}), snap: t.settings?.snap ?? true };
  t.media = t.media || [];
  return t;
}

// Does [start, start+length) fit on a track without touching other items?
export function fits(t: Timeline, trackId: string, start: number, length: number, ignore: string[] = []) {
  return !t.items.some(
    i => i.track === trackId && !ignore.includes(i.id) && start < end(i) - EPS && start + length > i.start + EPS,
  );
}

// A track of this kind where the span fits: the preferred one, else the nearest existing one, else a new one placed
// next to the preferred track (above it for pictures, below it for audio).
export function freeTrack(
  t: Timeline,
  kind: TrackKind,
  start: number,
  length: number,
  ignore: string[] = [],
  prefer: string | null = null,
) {
  const pref = prefer ? trackById(t, prefer) : null;
  if (pref && !pref.main && pref.kind === kind && fits(t, pref.id, start, length, ignore)) return pref.id;
  const same = t.tracks.filter(x => x.kind === kind && !x.main);
  const order = kind === "audio" ? same : [...same].reverse(); // pictures: the track nearest the main track first
  for (const x of order) if (fits(t, x.id, start, length, ignore)) return x.id;
  return addTrack(t, kind, pref && pref.kind === kind ? pref.id : null);
}

export function addTrack(t: Timeline, kind: TrackKind, nextTo: string | null = null) {
  const id = newId(t, kind === "audio" ? "a" : kind === "text" ? "t" : "v");
  const n = t.tracks.filter(x => x.kind === kind).length + 1;
  const track: Track = {
    id,
    kind,
    name: kind === "audio" ? `Audio ${n}` : kind === "text" ? `Text ${n}` : `Overlay ${n}`,
  };
  const at = nextTo ? t.tracks.findIndex(x => x.id === nextTo) : -1;
  if (kind === "audio") t.tracks.splice(at >= 0 ? at + 1 : t.tracks.length, 0, track);
  else {
    const m = t.tracks.findIndex(x => x.main);
    t.tracks.splice(at >= 0 ? at : m, 0, track);
  }
  return id;
}

// ---------- editing ----------
// Split one item at timeline time T. Returns the new right-hand piece, or null if T isn't inside it. `fps`, when
// given, snaps the cut to that item's own exact source frame.
export function splitItem(t: Timeline, it: EditItem, T: number, fps?: number) {
  if (T <= it.start + MIN_LEN / 2 || T >= end(it) - MIN_LEN / 2) return null;
  const src = snapSrc(it.in + (T - it.start) * (it.speed || 1), fps);
  const right: EditItem = { ...clone(it), id: newId(t), start: r3(T), in: src, fadeIn: 0, trans: null };
  // A camera move carries on across the cut: the left piece ends, and the right piece starts, where the camera was.
  if (it.move) {
    const mid = camAt(it.move, (T - it.start) / len(it));
    right.move = { ...it.move, from: mid };
    it.move = { ...it.move, to: mid };
  }
  it.out = src;
  it.fadeOut = 0;
  t.items.push(right);
  if (isMain(t, it)) {
    // A tie stays with whichever piece now contains the sound's own absolute position - one to the
    // right of the cut moves with the right-hand piece from here on, so a later move of that piece still drags it.
    for (const audio of t.items)
      if (audio.tie && audio.tie.to === it.id && audio.start >= right.start) audio.tie.to = right.id;
    rippleMain(t);
  }
  return right;
}

// Split at the playhead (⌘B): the selected items under it, or every item under it when nothing selected is.
export function splitAt(t: Timeline, T: number, selectedIds: string[] = []) {
  const under = t.items.filter(i => i.start < T && end(i) > T);
  const pick = under.filter(i => selectedIds.includes(i.id));
  const out: string[] = [];
  for (const it of pick.length ? pick : under) {
    const r = splitItem(t, it, T);
    if (r) out.push(r.id);
  }
  return out;
}

// CapCut's Q and W: delete the part of the selected items (or everything under the playhead) left / right of T.
export function trimTo(t: Timeline, T: number, side: "left" | "right", selectedIds: string[] = []) {
  const under = t.items.filter(i => i.start < T && end(i) > T);
  const pick = under.filter(i => selectedIds.includes(i.id));
  for (const it of pick.length ? pick : under) {
    const src = r3(it.in + (T - it.start) * (it.speed || 1));
    if (side === "left") {
      if (!isMain(t, it)) it.start = r3(T);
      it.in = src;
      it.fadeIn = 0;
    } else {
      it.out = src;
      it.fadeOut = 0;
    }
  }
  rippleMain(t);
}

export function removeItems(t: Timeline, ids: string[]) {
  // A tied item's clip disappearing never deletes the sound with it - the tie is cleared and it's
  // marked orphan instead, so it surfaces as needing attention rather than silently vanishing.
  const removing = new Set(ids);
  for (const it of t.items)
    if (it.tie && removing.has(it.tie.to)) {
      it.tie = null;
      it.orphan = true;
    }
  t.items = t.items.filter(i => !removing.has(i.id));
  rippleMain(t);
}

// Ties an audio item to a main-track clip at a fixed offset from its own start. false, changing
// nothing, if either id doesn't resolve to what a tie actually needs - normalizeEdit enforces the same rule on
// every save, so this just reports the same refusal immediately instead of silently writing a tie that would be
// stripped on the next normalize.
export function tieItem(t: Timeline, itemId: string, toId: string, offset: number): boolean {
  const it = itemById(t, itemId),
    to = itemById(t, toId);
  if (!it || it.type !== "audio" || !to || !isMain(t, to)) return false;
  it.tie = { to: toId, offset: r3(offset) };
  it.orphan = false;
  it.start = r3(to.start + it.tie.offset); // "at offset seconds from its start" - tying places it there, not just labels it
  return true;
}
// Clears a tie without touching where the item currently sits - it stays exactly where it was, just no longer
// following anything.
export function untieItem(t: Timeline, itemId: string): boolean {
  const it = itemById(t, itemId);
  if (!it) return false;
  it.tie = null;
  return true;
}

// Trim an edge to a new timeline time, within the source. Main-track trims ripple the clips after it. `fps`, when
// given, snaps the cut to that item's own exact source frame.
export function trimEdge(t: Timeline, it: EditItem, edge: "left" | "right", T: number, fps?: number) {
  const sp = it.speed || 1,
    max = it.srcDur ? it.srcDur : Infinity;
  if (edge === "left") {
    const fixedEnd = end(it);
    let src = snapSrc(it.in + (T - it.start) * sp, fps);
    src = clamp(src, 0, it.out - MIN_LEN * sp);
    if (!isMain(t, it)) {
      // Can't run into the item before it on the same track.
      const before = itemsOn(t, it.track)
        .filter(i => i.id !== it.id && end(i) <= it.start + 1e-6)
        .pop();
      const minStart = before ? end(before) : 0;
      const newStart = fixedEnd - (it.out - src) / sp;
      if (newStart < minStart) src = it.out - (fixedEnd - minStart) * sp;
      src = Math.max(0, src);
      it.start = r3(fixedEnd - (it.out - src) / sp);
    }
    it.in = r3(src);
  } else {
    let src = snapSrc(it.in + (T - it.start) * sp, fps);
    src = clamp(src, it.in + MIN_LEN * sp, max);
    if (!isMain(t, it)) {
      const after = itemsOn(t, it.track).find(i => i.id !== it.id && i.start >= it.start + 1e-6);
      if (after) src = Math.min(src, it.in + (after.start - it.start) * sp);
    }
    it.out = r3(src);
  }
  it.fadeIn = Math.min(it.fadeIn || 0, len(it) / 2);
  it.fadeOut = Math.min(it.fadeOut || 0, len(it) / 2);
  rippleMain(t);
}

// Move items onto the main track: put `ids` (in their current order) at index `at` among the main-track clips that
// aren't moving (the index mainIndexAt gives when told to ignore them).
export function reorderMain(t: Timeline, ids: string[], at: number) {
  const m = mainTrack(t);
  const moving = t.items.filter(i => ids.includes(i.id)).sort((a, b) => a.start - b.start);
  const rest = itemsOn(t, m.id).filter(i => !ids.includes(i.id));
  const order = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  let x = 0;
  for (const it of order) {
    const was = it.start;
    it.track = m.id;
    it.start = r3(x);
    shiftTied(t, it.id, it.start - was);
    x = end(it);
  }
  rippleMain(t);
}

// Where on the main track a drop at time T lands: the index of the clip whose middle is past T.
export function mainIndexAt(t: Timeline, T: number, ignore: string[] = []) {
  const list = itemsOn(t, mainTrack(t).id).filter(i => !ignore.includes(i.id));
  const i = list.findIndex(it => it.start + len(it) / 2 > T);
  return i < 0 ? list.length : i;
}

// Insert a new item on the main track at index `at`.
export function insertMain(t: Timeline, item: EditItem, at: number) {
  item.track = mainTrack(t).id;
  item.start = -1;
  t.items.push(item);
  reorderMain(t, [item.id], at);
}

// Set (or clear, with null) the transition into a main-track clip, within what the two clips allow.
export function setTransition(t: Timeline, it: EditItem, trans: Transition | null) {
  if (!isMain(t, it)) return false;
  const list = itemsOn(t, it.track),
    prev = list[list.indexOf(it) - 1];
  if (!prev) return false;
  it.trans = trans ? { type: trans.type, dur: r3(clamp(trans.dur, MIN_LEN, transLimit(prev, it))) } : null;
  rippleMain(t);
  return true;
}

// Times a dragged edge or item snaps to: 0, the playhead, every other item's edges.
export function snapPoints(t: Timeline, playhead: number, ignore: string[] = []) {
  const pts = new Set([0, r3(playhead)]);
  for (const i of t.items)
    if (!ignore.includes(i.id)) {
      pts.add(i.start);
      pts.add(end(i));
    }
  return [...pts];
}
export function snap(T: number, points: number[], tolerance: number) {
  let best = T,
    d = tolerance;
  for (const p of points) {
    const e = Math.abs(p - T);
    if (e <= d) {
      d = e;
      best = p;
    }
  }
  return best;
}

// Edit points for Up/Down: every item start and end, sorted.
export function editPoints(t: Timeline) {
  return [...new Set([0, ...t.items.flatMap(i => [i.start, end(i)])])].sort((a, b) => a - b);
}

// Paste a clipboard (items copied with their original starts) so the earliest lands at T. Main-track items are
// inserted into the main track at T; everything else goes on a free track of its kind.
export function paste(t: Timeline, clip: EditItem[], T: number) {
  if (!clip || !clip.length) return [];
  const first = Math.min(...clip.map(i => i.start)),
    ids: string[] = [];
  const main = clip.filter(i => i.fromMain).sort((a, b) => a.start - b.start);
  let at = mainIndexAt(t, T);
  for (const c of main) {
    const it: EditItem = { ...clone(c), id: newId(t), trans: null };
    delete it.fromMain;
    insertMain(t, it, at++);
    ids.push(it.id);
  }
  for (const c of clip.filter(i => !i.fromMain)) {
    const it: EditItem = { ...clone(c), id: newId(t), start: r3(T + c.start - first) };
    delete it.fromMain;
    it.track = freeTrack(t, kindOf(it.type), it.start, len(it), [], c.track);
    t.items.push(it);
    ids.push(it.id);
  }
  return ids;
}

// A still of the frame at T, held `hold` seconds, inserted after the split (CapCut's Freeze). `fps`, when given,
// snaps the held frame to that item's own exact source frame.
export function freezeAt(t: Timeline, it: EditItem, T: number, hold = 2, fps?: number) {
  if (it.type !== "video") return null;
  const src = snapSrc(it.in + (T - it.start) * (it.speed || 1), fps);
  const cam = it.move ? camAt(it.move, (T - it.start) / len(it)) : null;
  const right = splitItem(t, it, T, fps);
  const still: EditItem = {
    ...clone(it),
    id: newId(t),
    type: "video",
    freeze: src,
    in: 0,
    out: hold,
    speed: 1,
    srcDur: null,
    start: r3(T),
    fadeIn: 0,
    fadeOut: 0,
    volume: 0,
    trans: null,
    move: cam ? { from: cam, to: cam, ease: false } : null, // held where the camera was
  };
  if (isMain(t, it)) {
    const m = itemsOn(t, it.track);
    insertMain(t, still, m.indexOf(right || it) + (right ? 0 : 1));
  } else {
    // Push the right half (and anything after it on the track) along by the hold.
    for (const x of itemsOn(t, it.track)) if (x.start >= T - 1e-6) x.start = r3(x.start + hold);
    t.items.push(still);
  }
  return still.id;
}

// ---------- undo and redo ----------
// Snapshots of the timeline before each change; at most `limit` kept.
export class History {
  private undos: string[] = [];
  private redos: string[] = [];
  constructor(private limit = 200) {}
  record(before: Timeline) {
    this.undos.push(JSON.stringify(before));
    if (this.undos.length > this.limit) this.undos.shift();
    this.redos.length = 0;
  }
  undo(current: Timeline): Timeline | null {
    const s = this.undos.pop();
    if (!s) return null;
    this.redos.push(JSON.stringify(current));
    return JSON.parse(s);
  }
  redo(current: Timeline): Timeline | null {
    const s = this.redos.pop();
    if (!s) return null;
    this.undos.push(JSON.stringify(current));
    return JSON.parse(s);
  }
  get canUndo() {
    return this.undos.length > 0;
  }
  get canRedo() {
    return this.redos.length > 0;
  }
  clear() {
    this.undos.length = 0;
    this.redos.length = 0;
  }
}
