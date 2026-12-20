// The Edit step (Darkroom's own editor, in place of CapCut): the film's timeline (in the database with the film; previously stored as edit.json), its
// media library, the voiceover lines and voices, and the render to the film's final video for Post. The timeline rules
// live in shared/edit.ts so the page, this file and the tests agree. Brought back and then extended.
// The cut belongs to a person: the first timeline is every clip in shot order, whole and uncut, and nothing is trimmed automatically.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { HttpError } from "../lib/http.js";
import { errorText } from "../lib/errors.js";
import { ProviderError } from "../lib/retry.js";
import { ensureDir, mimeFor, parseDataUrl, slug } from "../lib/fsx.js";
import {
  readEditDoc,
  writeEditDoc,
  listEditHistory,
  readEditHistoryEntry,
  readClipCache,
  writeClipCache,
  EditConflictError,
} from "../store/films.js";
import {
  projectDir,
  assetPath,
  assetUrl,
  loadProject,
  mutate,
  recordGeneration,
  recordFailedGeneration,
  assertBudget,
} from "./projects.js";
import { ensureFilmLocal, fileAsset, saveAsset } from "./assets.js";
import { getAsset } from "../store/assets.js";
import { adoptFinal } from "./final.js";
import { hasFfmpeg } from "./exporter.js";
import { listGenerations, insertOutcome } from "../store/records.js";
import { contactSheet, type SheetTile } from "../lib/contactsheet.js";
import {
  attackOffset,
  levelOf,
  trimAudioFile,
  capPeak,
  analyzeClip,
  parseFrameRate,
  type ClipAnalysis,
} from "../lib/media.js";
import type { Film, Frame, Shot, Location } from "../../shared/types.js";
import { sizeOf } from "../../shared/format.js";
import { finalFile } from "../../shared/frames.js";
import { spokenLines } from "../../shared/clips.js";
import { castOf, charById, nameOf, MAIN } from "../../shared/cast.js";
import { setRoot } from "../../shared/continuity.js";
import {
  normalizeEdit,
  EDIT_VERSION,
  FPS,
  secondsToFrames,
  framesToSeconds,
  len,
  end,
  duration,
  r3,
  itemsOn,
  itemById,
  isMain,
  mainTrack,
  trackById,
  freeTrack,
  newId,
  clipLabel,
  splitItem,
  trimEdge,
  removeItems,
  reorderMain,
  setTransition,
  tieItem,
  untieItem,
  freezeAt,
  timelineView,
  windowTimeline,
  DEFAULT_VOLUME,
  type EditItem,
  type ItemType,
  type MediaEntry,
  type Timeline,
  type TransType,
  type CamMove,
  type AudioRole,
} from "../../shared/edit.js";
import { VOICE, MOCK, INTERPOLATION, FOLEY } from "../config.js";
import * as eleven from "../providers/elevenlabs.js";
import * as fal from "../providers/fal.js";

// Voices chosen per character, kept with the timeline (the editor's, never a plan's).
export interface EditFile extends Timeline {
  // A derived, response-only decoration - computed fresh from the cast's own ttsVoice by getEdit and
  // setVoice, never stored. loadTimeline never attaches this; nothing that writes the document ever sees it set.
  voices?: Record<string, { id: string; name: string }>;
}

// ---------- probing media ----------
interface Probe {
  dur: number | null;
  hasAudio: boolean;
  w?: number | null;
  h?: number | null;
  // The video stream's own real fps/frame count - never the engine's render-grid FPS=30.
  // Folded into this same call (and this same cache) rather than a second ffprobe invocation: split/trim/freeze
  // need this on every call that touches a video item, and a separate child process per call is what pushed this
  // test suite over a real process ceiling once (found running the full suite, not any one test in isolation).
  fps?: number | null;
  frames?: number | null;
}
const probeCache = new Map<string, Probe>();
export function probe(file: string): Probe {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { dur: null, hasAudio: false };
  }
  const key = `${file}:${st.mtimeMs}`;
  const hit = probeCache.get(key);
  if (hit) return hit;
  let out: Probe = { dur: null, hasAudio: false };
  try {
    const r = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height,r_frame_rate,nb_frames",
        "-of",
        "json",
        file,
      ],
      { encoding: "utf8" },
    );
    if (r.status === 0) {
      const j = JSON.parse(r.stdout),
        streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string; nb_frames?: string }[] =
          j.streams || [],
        v = streams.find(s => s.codec_type === "video");
      const d = parseFloat(j.format && j.format.duration);
      const fps = v?.r_frame_rate ? parseFrameRate(v.r_frame_rate) : null;
      let frames = v?.nb_frames ? parseInt(v.nb_frames, 10) : NaN;
      if (fps && (!Number.isFinite(frames) || frames <= 0)) frames = d > 0 ? Math.round(d * fps) : NaN;
      out = {
        dur: d > 0 ? r3(d) : null,
        hasAudio: streams.some(s => s.codec_type === "audio"),
        w: v?.width ?? null,
        h: v?.height ?? null,
        fps: fps && fps > 0 ? Math.round(fps * 1000) / 1000 : null,
        frames: Number.isFinite(frames) && frames > 0 ? frames : null,
      };
    }
  } catch {
    /* no ffprobe: durations unknown */
  }
  probeCache.set(key, out);
  return out;
}

const TYPE_BY_EXT: Record<string, ItemType> = {
  ".mp4": "video",
  ".mov": "video",
  ".webm": "video",
  ".m4v": "video",
  ".jpg": "image",
  ".jpeg": "image",
  ".png": "image",
  ".webp": "image",
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".aac": "audio",
  ".ogg": "audio",
  ".flac": "audio",
};
export const typeOfFile = (f: string) => TYPE_BY_EXT[path.extname(f).toLowerCase()] || null;

// The real fps to snap a cut on THIS item to - undefined for anything that isn't a video with a real file (an
// image, a freeze-still, a missing asset), which split/trim/freeze treat exactly as before (today's plain r3
// rounding, no snapping). Reads through `probe()` above rather than a separate ffprobe call:
// fps/frames are a byproduct of the same probe every one of these paths already makes for width/height/duration,
// sharing its cache - a second child process per call is what pushed this test suite over a real process ceiling
// once (found running the full suite, not any one test in isolation).
function itemFps(projectId: string, it: EditItem): number | undefined {
  if (it.type !== "video" || !it.file) return undefined;
  return probe(assetPath(projectId, it.file)).fps ?? undefined;
}

// A timelineView() resolver bound to one project - every MCP reply that includes the compact view passes this,
// so a trim always shows in that clip's own real source frames.
function fpsOf(projectId: string): (it: EditItem) => number | null {
  return it => itemFps(projectId, it) ?? null;
}

// Where split/trim/freeze's srcFrame actually lands: a SOURCE frame of the item's own real fps for a video item,
// so a cut lands exactly on a source frame - or a plain TIMELINE frame (the render-output grid, FPS=30) for
// anything without a source frame grid to speak of (text, audio, an image, or a video whose fps couldn't be
// read). Returns the timeline time the engine's own functions take, plus the fps to pass through for snapping.
function cutTimelineTime(projectId: string, it: EditItem, srcFrame: number): { T: number; fps?: number } {
  const srcFps = itemFps(projectId, it);
  if (srcFps) {
    const srcSeconds = framesToSeconds(srcFrame, srcFps);
    return { T: r3(it.start + (srcSeconds - it.in) / (it.speed || 1)), fps: srcFps };
  }
  return { T: framesToSeconds(srcFrame, FPS) };
}

// ---------- the library: the film's own shots and song, plus anything added in the editor ----------
export interface LibraryItem extends MediaEntry {
  shotId?: string | number;
  thumb?: string | null;
  approved?: boolean;
  vo?: string;
  still?: boolean;
  part?: boolean; // a clip shot's own start/middle/last frame, nested under it (never set on its clip or on a still shot)
}
export async function library(projectId: string, given?: EditFile): Promise<LibraryItem[]> {
  const t = given || (await loadTimeline(projectId, { build: false }));
  const p = await loadProject(projectId),
    items: LibraryItem[] = [];
  await ensureFilmLocal(projectId, p, t.media); // each file is probed for its length below
  p.shots.forEach((s, i) => {
    const name = `${String(i + 1).padStart(2, "0")} ${s.label || "Shot"}`;
    if (s.tier !== "still" && s.clip && s.clip.file) {
      const pr = probe(assetPath(projectId, s.clip.file));
      items.push({
        id: `shot-${s.id}`,
        type: "video",
        file: s.clip.file,
        name,
        dur: pr.dur,
        hasAudio: pr.hasAudio,
        shotId: s.id,
        thumb: finalFile(s.frame),
        approved: s.clip.status === "approved",
        vo: s.vo || "",
        origin: "shot",
      });
      // The chain this clip came from, nested under it: grab any of these frames as a still instead.
      const chain: [string, string, Frame][] = [
        ["frame", "Start frame", s.frame],
        ...s.mid.map((fr, i): [string, string, Frame] => [`mid-${i}`, `Middle frame ${i + 1}`, fr]),
        ["end", "Last frame", s.end],
      ];
      for (const [key, label, fr] of chain) {
        const file = finalFile(fr);
        if (!file) continue;
        items.push({
          id: `shot-${s.id}-${key}`,
          type: "image",
          file,
          name: `${name}: ${label}`,
          dur: 3,
          shotId: s.id,
          thumb: file,
          approved: fr.status === "approved",
          origin: "shot",
          still: true,
          part: true,
        });
      }
    } else if (s.frame && s.frame.file)
      items.push({
        id: `shot-${s.id}`,
        type: "image",
        file: finalFile(s.frame) as string,
        name,
        dur: Number(s.dur) || 3,
        shotId: s.id,
        thumb: finalFile(s.frame),
        approved: s.frame.status === "approved",
        vo: s.vo || "",
        origin: "shot",
        still: true,
      });
  });
  if (p.song && p.song.file) {
    const pr = probe(assetPath(projectId, p.song.file));
    items.push({
      id: "song",
      type: "audio",
      file: p.song.file,
      name: p.song.name || "Song",
      dur: pr.dur,
      origin: "song",
    });
  }
  for (const m of t.media) items.push({ ...m, origin: m.origin || "upload" });
  return items;
}

// Files dropped into assets/edit by hand (Finder) show up in the library on the next load.
function adoptLooseFiles(projectId: string, t: EditFile) {
  const dir = assetPath(projectId, "edit");
  if (!fs.existsSync(dir)) return false;
  let added = false;
  for (const name of fs.readdirSync(dir)) {
    const rel = `edit/${name}`,
      type = typeOfFile(name);
    if (!type || name.startsWith(".") || t.media.some(m => m.file === rel)) continue;
    t.media.push(
      mediaEntry(projectId, t, rel, type, name.replace(/\.[^.]+$/, "").replace(/_\d{14}(-\d+)?$/, ""), "upload"),
    );
    added = true;
  }
  return added;
}

function mediaEntry(
  projectId: string,
  t: EditFile,
  rel: string,
  type: ItemType,
  name: string,
  origin: string,
  extra: Record<string, unknown> = {},
): MediaEntry {
  const pr = type === "image" ? { dur: null, hasAudio: false } : probe(assetPath(projectId, rel));
  let n = t.media.length + 1;
  while (t.media.some(m => m.id === `m${n}`)) n++;
  return { id: `m${n}`, type, file: rel, name, dur: pr.dur, hasAudio: pr.hasAudio, origin, ...extra };
}

// Adds a media entry for a file this call just wrote to assets/edit/ (an upload, a voiceover or sound-effect
// take) — unless adoptLooseFiles, scanning the same directory inside this same loadTimeline call, already beat
// it to the exact same file: the file hits disk before it's registered, so a loose-file scan landing in that
// gap is a real race, not a hypothetical one. When that happens, this call knows the real story (what it is,
// why, whose line it is) where adoptLooseFiles only ever guessed generically — so its metadata overwrites the
// guess on the same entry, rather than leaving the guess in place or adding a second entry for one file.
function addMedia(
  projectId: string,
  t: EditFile,
  rel: string,
  type: ItemType,
  name: string,
  origin: string,
  extra: Record<string, unknown> = {},
): MediaEntry {
  const existing = t.media.find(m => m.file === rel);
  if (existing) return Object.assign(existing, { type, name, origin, ...extra });
  const entry = mediaEntry(projectId, t, rel, type, name, origin, extra);
  t.media.push(entry);
  return entry;
}

// ---------- the timeline ----------
// First open: every shot on the main track in shot order, whole and uncut (like dragging them all into CapCut), the
// song on the music track, and voiceover and sound-effect tracks ready.
// Free tracks, no role names: 2 picture tracks above Main, 3 sound tracks below - all kept
// even while empty, like the named tracks they replace; a track past these is added only when something's
// dropped beyond them. What a track held used to be its name; now it's each item's own `role`.
export async function buildDefault(projectId: string): Promise<EditFile> {
  const musicTrack = "a3";
  const t: EditFile = {
    version: EDIT_VERSION,
    // No `rev`: this timeline has never been written, so there's no revision yet for a conflict check to compare
    // against (0 would wrongly claim a real row at revision 0 exists).
    tracks: [
      { id: "t1", kind: "text", name: "Text", keep: true },
      { id: "v2", kind: "video", name: "Overlay 1", keep: true },
      { id: "v3", kind: "video", name: "Overlay 2", keep: true },
      { id: "v1", kind: "video", name: "Main", main: true },
      { id: "a1", kind: "audio", name: "Audio 1", keep: true },
      { id: "a2", kind: "audio", name: "Audio 2", keep: true },
      { id: musicTrack, kind: "audio", name: "Audio 3", keep: true },
    ],
    items: [],
    media: [],
    settings: { snap: true },
  };
  let x = 0,
    n = 1;
  for (const m of await library(projectId, t)) {
    if (m.origin !== "shot" || m.part) continue;
    const srcDur = m.type === "video" ? m.dur : null,
      out = srcDur || Number(m.dur) || 3;
    t.items.push(item(`i${n++}`, "v1", m, x, out, srcDur));
    x += out;
  }
  const song = (await library(projectId, t)).find(m => m.id === "song");
  if (song)
    t.items.push({
      ...item(`i${n++}`, musicTrack, song, 0, Math.min(song.dur || x, Math.max(x, 1)), song.dur),
      role: "music",
    });
  return normalizeEdit(t) as EditFile;
}
const item = (
  id: string,
  track: string,
  m: LibraryItem,
  start: number,
  out: number,
  srcDur: number | null,
): EditItem => ({
  id,
  track,
  type: m.type,
  file: m.file,
  name: m.name,
  shotId: m.shotId ?? null,
  start: r3(start),
  in: 0,
  out: r3(out),
  speed: 1,
  volume: 1,
  fadeIn: 0,
  fadeOut: 0,
  opacity: 1,
  scale: 1,
  x: 0,
  y: 0,
  srcDur,
  hasAudio: !!m.hasAudio,
  thumb: m.thumb || null,
});

// Voices moved onto the character. Applies every legacy `tl.voices[charId]` entry onto that
// character's own `ttsVoice` in place, never overwriting one already set. Returns whether anything changed, so a
// caller can tell a real migration from a no-op.
function applyLegacyVoices(film: Film, legacy: Record<string, { id: string; name: string }>): boolean {
  let changed = false;
  for (const c of castOf(film)) {
    const v = legacy[String(c.id)];
    if (!v || c.ttsVoice) continue;
    changed = true;
    if (c.id === MAIN) film.character.ttsVoice = v;
    else {
      const real = (film.cast || []).find(x => x.id === c.id);
      if (real) real.ttsVoice = v;
    }
  }
  return changed;
}
// A real one-time migration, not a read-time translation repeated forever: a film whose Edit document still has
// the old per-timeline voices map gets it copied onto each character once, then the map is deleted from the
// document and that's saved too. After this runs, the document never has a voices key again, and this is a no-op
// on every later load (legacy is empty, so there's nothing to do).
async function migrateVoicesOnce(projectId: string, p: Film, t: EditFile): Promise<void> {
  const legacy = t.voices;
  if (!legacy || !Object.keys(legacy).length) return;
  applyLegacyVoices(p, legacy); // keep this call's own in-memory film in sync with what mutate below persists
  await mutate(projectId, (q: Film) => {
    applyLegacyVoices(q, legacy);
  });
  delete t.voices;
  try {
    t.rev = await writeEditDoc(projectId, t, {
      baseRev: t.rev ?? 0,
      by: "human",
      label: "Moved voices onto the cast",
    });
  } catch (e) {
    // Another read already migrated this film first (a race, not a real conflict): the end state - no stored
    // voices map - is already what this call wanted, so there's nothing left to do.
    if (!(e instanceof EditConflictError)) throw e;
  }
}
// What a cast member's own voice looks like right now, fresh from the film - never read from the Edit document,
// which no longer stores this at all. getEdit and setVoice attach this to their own response; nothing that goes
// on to write the document ever does. Legacy-speaker voices (p.legacyVoices, keyed by "name:<speaker>" for a line
// the cast has no match for) are folded in alongside real characters' - the Voice tab reads both through this one map.
const deriveVoices = (p: Film): Record<string, { id: string; name: string }> =>
  Object.fromEntries([
    ...Object.entries(p.legacyVoices || {}),
    ...castOf(p)
      .filter(c => c.ttsVoice)
      .map(c => [String(c.id), c.ttsVoice!]),
  ]);

// Free tracks and roles: a film from before this shipped still has audio tracks literally
// named "Voiceover"/"Music"/"Sound effects" - role replaces the name as the carrier of meaning now. A real
// one-time rewrite, the same shape as migrateVoicesOnce above (not a repeated read-time translation, which step
// 3's first pass got wrong before this feature even reached this step): every item on a legacy-named track that
// doesn't already have a role gets the matching one, the track's name is cleared to a generic one, and that's
// saved once. After that, no track is named any of the three, so this is a genuine no-op on every later load.
const LEGACY_TRACK_ROLE: Record<string, AudioRole> = { Voiceover: "voice", Music: "music", "Sound effects": "effect" };
async function migrateTrackRolesOnce(projectId: string, t: EditFile): Promise<void> {
  const legacy = t.tracks.filter(tr => tr.kind === "audio" && LEGACY_TRACK_ROLE[tr.name]);
  if (!legacy.length) return;
  for (const tr of legacy) {
    const role = LEGACY_TRACK_ROLE[tr.name];
    for (const it of t.items) if (it.track === tr.id && it.type === "audio" && !it.role) it.role = role;
  }
  const audioTracks = t.tracks.filter(tr => tr.kind === "audio");
  for (const tr of legacy) tr.name = `Audio ${audioTracks.indexOf(tr) + 1}`;
  try {
    t.rev = await writeEditDoc(projectId, t, {
      baseRev: t.rev ?? 0,
      by: "human",
      label: "Moved audio tracks from named roles to tagged items",
    });
  } catch (e) {
    // Another read already migrated this film first (a race, not a real conflict): the end state - no track
    // named Voiceover/Music/Sound effects - is already what this call wanted.
    if (!(e instanceof EditConflictError)) throw e;
  }
}

export async function loadTimeline(projectId: string, { build = true } = {}): Promise<EditFile> {
  const p = await loadProject(projectId); // 404s on an unknown film
  let t: EditFile | null = await readEditDoc<EditFile>(projectId);
  if (!t)
    t = build
      ? await buildDefault(projectId)
      : { version: EDIT_VERSION, tracks: [], items: [], media: [], settings: { snap: true } };
  t.media = t.media || [];
  await migrateVoicesOnce(projectId, p, t);
  await migrateTrackRolesOnce(projectId, t);
  // A convenience, not an edit: if it loses a race with a real write, the dropped file is picked up the next time
  // the timeline loads instead of failing this read.
  if (build && adoptLooseFiles(projectId, t)) {
    try {
      t.rev = await writeEditDoc(projectId, t, {
        baseRev: t.rev ?? 0,
        by: "human",
        label: "Found files dropped into Edit",
      });
    } catch (e) {
      if (!(e instanceof EditConflictError)) throw e;
    }
  }
  return build ? (normalizeEdit(t) as EditFile) : t;
}

const CONFLICT_RETRIES = 3;
// Loads the timeline fresh, lets `mutate` change it, normalizes and saves — retried if another write (the page's
// autosave, another MCP call) lands in between reading and saving, so a transient race re-applies the change
// against the newer base instead of just dropping it. `mutate` must be safe to call again on a retry (no real
// side effects of its own — do those, like an ElevenLabs call or writing an asset file, before calling this).
async function saveEditChange<T>(
  projectId: string,
  by: "human" | "claude",
  mutate: (t: EditFile) => { result: T; label: string } | Promise<{ result: T; label: string }>,
): Promise<{ t: EditFile; result: T }> {
  for (let attempt = 0; ; attempt++) {
    const t = await loadTimeline(projectId);
    const { result, label } = await mutate(t);
    normalizeEdit(t);
    try {
      t.rev = await writeEditDoc(projectId, t, { baseRev: t.rev ?? 0, by, label });
      return { t, result };
    } catch (e) {
      if (e instanceof EditConflictError && attempt < CONFLICT_RETRIES - 1) continue;
      throw e;
    }
  }
}

export async function getEdit(projectId: string) {
  const t = await loadTimeline(projectId);
  t.voices = deriveVoices(await loadProject(projectId));
  return {
    timeline: t,
    library: await library(projectId, t),
    lines: await voiceLines(projectId),
    models: VOICE.models,
    model: VOICE.model,
    voiceReady: eleven.ready(),
    ffmpeg: hasFfmpeg(),
    render: renderStatus(projectId),
    // This month's ElevenLabs balance, for the small usage note on Edit's Audio tab. Best-effort: never blocks the
    // page load on the usage check (the same "informational, never blocking on its own failure" choice makeVoice
    // and makeAudioDraft already make).
    usage: eleven.ready() ? await eleven.usage().catch(() => null) : null,
  };
}

// get_edit (MCP): the compact form by default — one line per item, numbered the way the Edit page
// reads (clipLabel), so "clip 2" means the same thing to a person and to Claude — with the recent, labeled edit
// history. `detail: true` returns the same full payload the Edit page itself loads.
export async function getEditForClaude(projectId: string, { detail = false, historyLimit = 10 } = {}) {
  if (detail) return getEdit(projectId);
  const t = await loadTimeline(projectId);
  return {
    rev: t.rev ?? 0,
    tracks: t.tracks.map(tr => ({ id: tr.id, kind: tr.kind, name: tr.main ? "Main" : tr.name })),
    view: timelineView(t, fpsOf(projectId)),
    lines: await voiceLines(projectId),
    history: await listEditHistory(projectId, historyLimit),
  };
}

// The page sends the whole timeline. Files are never taken from the page: an item may only point at a file the
// film already has, so a bad save can't reach outside the project. Library stays the server's, and voices
// aren't part of the document at all anymore - whatever stray copy the page's own in-memory state carries
// (getEdit attaches one to its response) is stripped here rather than let back into storage.
export async function saveTimeline(projectId: string, incoming: Timeline, label = "Edit") {
  const cur = await loadTimeline(projectId);
  const t = normalizeEdit({ ...incoming, media: cur.media }) as EditFile;
  delete t.voices;
  for (const it of t.items) {
    if (it.type === "text") {
      it.file = null;
      continue;
    }
    if (
      !it.file ||
      it.file.includes("..") ||
      !(fs.existsSync(assetPath(projectId, it.file)) || (await getAsset(projectId, it.file)))
    )
      throw new HttpError(400, `"${it.name || it.id}" points at a file this film doesn't have.`);
  }
  // Refused (EditConflictError, 409) if Claude (or another tab) wrote since the page last loaded or saved: the
  // page re-reads rather than silently overwriting what it hasn't seen.
  t.rev = await writeEditDoc(projectId, t, { baseRev: incoming.rev ?? 0, by: "human", label });
  return { rev: t.rev };
}

// The Edit page's short poll: just enough to notice a write it hasn't seen — Claude's, or another
// tab's — without loading the whole timeline and library every few seconds. `limit` is 10 for the poll and the
// history panel's default view, higher for its "Show all".
export async function editStatus(projectId: string, limit = 10) {
  const t = await loadTimeline(projectId, { build: false });
  return { rev: t.rev ?? 0, history: await listEditHistory(projectId, limit) };
}

// One history entry's content plus what it's labelled, for Undo/Redo to restore and say what they restored.
export async function historyEntry(projectId: string, id: number) {
  const entry = await readEditHistoryEntry<EditFile>(projectId, id);
  if (!entry) throw new HttpError(404, `No history entry ${id} for this film.`);
  return entry;
}

// ---------- edit_timeline (Claude edits the cut on request) ----------
// One edit op, dispatched straight onto shared/edit.ts's own editing functions — the same ones the page's mouse
// and keyboard shortcuts call, so Claude can't reach any behavior the page itself doesn't have.
// Every time field here is now FRAMES, in one of two grids - converted to/from seconds right
// where each op is applied (below), never stored as frames. split/trim/freeze's `at` is a SOURCE frame of the
// item being cut (that clip's own real fps, so a cut lands exactly on a source frame - this is the one semantic
// change, not just a unit change: it used to be a timeline position). Everything else (`start`, `hold`, `offset`,
// `fields.fadeIn/fadeOut`) is a TIMELINE frame at the render-output grid (FPS=30, shared/edit.ts) - a position or
// duration on the finished timeline, not tied to any one source file.
// Every frame field's name (grid-naming addition) says which grid it's on, so a source
// frame can never be mistaken for a timeline frame or vice versa - srcFrame/srcFrames always mean a specific
// clip's own real fps; tlFrame/tlFrames always mean the fixed 30fps render-output grid. The wire schema
// (mcp/tools.ts) is a discriminated union keyed by `op`, so an op's own object type literally has no field for
// the other grid - not just a naming convention, a schema-level impossibility. This type is the loose superset
// `applyOps`' switch below discriminates at runtime the same way it always has.
export interface EditOp {
  op: "split" | "trim" | "remove" | "move" | "reorder" | "set" | "transition" | "freeze" | "tie" | "untie";
  id?: string; // split, trim, move, set, transition, freeze, tie, untie
  ids?: string[]; // remove, reorder (many at once)
  srcFrame?: number; // split, freeze: the SOURCE frame (that item's own real fps) to cut/hold at. trim: the
  // source frame the cut edge moves to. Never the timeline grid - there's no tlFrame equivalent for these ops.
  edge?: "left" | "right"; // trim
  tlFrame?: number; // move: a new timeline position (render grid, FPS=30) - never a source frame.
  track?: string; // move: a new track id
  index?: number; // reorder: 0-based index among the main track's other clips the moved ones land at
  fields?: Partial<Pick<EditItem, "speed" | "volume" | "opacity" | "scale" | "x" | "y" | "muted" | "flag" | "role">> & {
    fadeInTlFrames?: number; // set - timeline frames; converted to EditItem.fadeIn (seconds) before being applied
    fadeOutTlFrames?: number; // set - timeline frames; converted to EditItem.fadeOut (seconds) before being applied
  }; // never status: that's setSoundStatus's own job, with its "Claude can't approve" guard.
  trans?: { type: TransType; tlFrames: number } | null; // transition - tlFrames: a timeline-frame duration
  holdTlFrames?: number; // freeze: timeline frames to hold (default FPS*2, i.e. 2s)
  to?: string; // tie: the main-track item id to tie to
  offsetTlFrames?: number; // tie: timeline frames from that clip's own start to this item's start
}

function requireItem(t: Timeline, id: string): EditItem {
  const it = itemById(t, id);
  if (!it)
    throw new HttpError(404, `No item "${id}" on the current timeline (rev ${t.rev ?? 0}). Call get_edit again.`);
  return it;
}

// All ops apply, or none do (one batch, one revision): refused outright if baseRev isn't the timeline's current
// revision, so Claude always re-reads before retrying rather than editing blind. Every call appends one labeled
// edit_history row (by: "claude"), the same as the page's own saves, so a person's Undo on the Edit page reaches it.
export async function applyOps(projectId: string, baseRev: number, ops: EditOp[], label: string) {
  if (!ops.length) throw new HttpError(400, "No ops given.");
  // The real, authoritative conflict check is writeEditDoc's own (atomic, names what changed) — this just
  // mutates `t` in memory; a stale baseRev is caught there, below, before anything is persisted.
  const t = await loadTimeline(projectId);
  for (const o of ops) {
    switch (o.op) {
      case "split": {
        const it = requireItem(t, o.id!);
        const { T, fps } = cutTimelineTime(projectId, it, Number(o.srcFrame));
        if (!splitItem(t, it, T, fps))
          throw new HttpError(
            400,
            `${clipLabel(t, it)}: source frame ${o.srcFrame} isn't inside it, so there's nothing to split there.`,
          );
        break;
      }
      case "trim": {
        const it = requireItem(t, o.id!);
        const { T, fps } = cutTimelineTime(projectId, it, Number(o.srcFrame));
        trimEdge(t, it, o.edge === "left" ? "left" : "right", T, fps);
        break;
      }
      case "remove": {
        const ids = o.ids || (o.id ? [o.id] : []);
        if (!ids.length) throw new HttpError(400, "A remove op needs id or ids.");
        for (const id of ids) requireItem(t, id); // a typo'd id fails the whole batch, not a silent partial delete
        removeItems(t, ids);
        break;
      }
      case "move": {
        const it = requireItem(t, o.id!);
        if (o.track) it.track = o.track;
        if (o.tlFrame != null) {
          it.start = framesToSeconds(Number(o.tlFrame), FPS);
          // An explicit move of a tied item is Claude or a person deliberately repositioning it (fit_audio's own
          // job): keep it tied, but to the new relationship, not the stale one - rippleMain's own delta-follow
          // is for when the CLIP moves, never for undoing a move aimed at the sound itself.
          if (it.tie) {
            const to = itemById(t, it.tie.to);
            if (to) it.tie = { to: to.id, offset: r3(it.start - to.start) };
          }
        }
        break;
      }
      case "tie": {
        const it = requireItem(t, o.id!);
        if (!o.to) throw new HttpError(400, "A tie op needs to (the main-track item id to tie to).");
        if (!tieItem(t, it.id, o.to, o.offsetTlFrames != null ? framesToSeconds(Number(o.offsetTlFrames), FPS) : 0))
          throw new HttpError(
            400,
            `Can't tie ${clipLabel(t, it)} to "${o.to}": it must be an audio item, and "${o.to}" must be a real item on the main track.`,
          );
        break;
      }
      case "untie": {
        untieItem(t, requireItem(t, o.id!).id);
        break;
      }
      case "reorder": {
        if (!o.ids?.length || o.index == null) throw new HttpError(400, "A reorder op needs ids and index.");
        for (const id of o.ids) requireItem(t, id);
        reorderMain(t, o.ids, Number(o.index));
        break;
      }
      case "set": {
        const it = requireItem(t, o.id!);
        // fadeInTlFrames/fadeOutTlFrames are the wire names (timeline frames); EditItem's own fields are
        // fadeIn/fadeOut (seconds) - converted and renamed here, everything else in `fields` passes through as-is.
        const { fadeInTlFrames, fadeOutTlFrames, ...rest } = o.fields || {};
        const fields: Partial<EditItem> = { ...rest };
        if (fadeInTlFrames != null) fields.fadeIn = framesToSeconds(Number(fadeInTlFrames), FPS);
        if (fadeOutTlFrames != null) fields.fadeOut = framesToSeconds(Number(fadeOutTlFrames), FPS);
        Object.assign(it, fields);
        break;
      }
      case "transition": {
        const it = requireItem(t, o.id!);
        const trans = o.trans ? { type: o.trans.type, dur: framesToSeconds(o.trans.tlFrames, FPS) } : null;
        if (!setTransition(t, it, trans))
          throw new HttpError(
            400,
            `${clipLabel(t, it)} can't take a transition (it isn't on the main track after another clip).`,
          );
        break;
      }
      case "freeze": {
        const it = requireItem(t, o.id!);
        const { T, fps } = cutTimelineTime(projectId, it, Number(o.srcFrame));
        const hold = o.holdTlFrames != null ? framesToSeconds(Number(o.holdTlFrames), FPS) : 2;
        if (!freezeAt(t, it, T, hold, fps))
          throw new HttpError(
            400,
            `${clipLabel(t, it)}: source frame ${o.srcFrame} isn't inside it, or it isn't a video clip.`,
          );
        break;
      }
      default:
        throw new HttpError(400, `Unknown op "${(o as EditOp).op}".`);
    }
  }
  normalizeEdit(t);
  t.rev = await writeEditDoc(projectId, t, { baseRev, by: "claude", label });
  return { rev: t.rev, timeline: timelineView(t, fpsOf(projectId)) };
}

// Places (or repositions) a sound at a frame time Claude found with render_frames, measuring its own attack
// offset in the file rather than making Claude hand-calculate a start time (a "place by
// frame" convenience). A thin wrapper over the same tie-aware "move" op applyOps already has - start = the frame time minus
// the measured offset, and if the item is tied, move's own logic already recomputes the tie's offset to match.
export async function placeSoundAtFrame(
  projectId: string,
  { itemId, tlFrame, baseRev }: { itemId: string; tlFrame: number; baseRev: number },
) {
  const t = await loadTimeline(projectId);
  const it = itemById(t, itemId);
  if (!it)
    throw new HttpError(404, `No item "${itemId}" on the current timeline (rev ${t.rev ?? 0}). Call get_edit again.`);
  if (it.type !== "audio" || !it.file) throw new HttpError(400, `"${itemId}" isn't a placeable sound.`);
  const offset = attackOffset(assetPath(projectId, it.file));
  const atSeconds = framesToSeconds(Number(tlFrame), FPS);
  const placedTlFrame = secondsToFrames(Math.max(0, r3(atSeconds - offset)), FPS);
  return applyOps(
    projectId,
    baseRev,
    [{ op: "move", id: itemId, tlFrame: placedTlFrame }],
    `placed ${clipLabel(t, it)} at tl frame ${tlFrame}`,
  );
}

// ---------- clip analysis and suggested cuts ----------
// Both tools only ever run when a person asks, in chat; neither runs automatically from inside another tool
// (the "final cut is human" principle). analyze_clip is pure measurement - suggest_cuts is the one
// that proposes a batch, and it previews by default (dryRun).
//
// Narrow claim, checked against real cuts (61 clips from
// both finished films): settleFrame only reliably means a genuine dead tail - motion that stops and stays
// stopped - and even there it's approximate, not exact. It has no way to see a pacing cut made before motion
// actually stops, a cut made to dodge a later motion event, a deliberate short punch-in, or a dialogue/line hold -
// real patterns in those edits that account for most of their real tail trims. Don't extend this to claim
// more than that without new validation against real data.
const CLIP_ANALYSIS_KIND = "motion_analysis";
export interface ClipAnalysisResult extends ClipAnalysis {
  file: string;
  computedAt: string;
}
interface CachedClipAnalysis extends ClipAnalysisResult {
  sourceMtimeMs: number;
}

// Computed once per source file and cached (keyed by file path, not an EditItem id, so a source split and used
// twice shares one result) - recomputed only if the file's mtime changed since, or `force` asks for it fresh.
export async function analyzeClipForClaude(
  projectId: string,
  file: string,
  force = false,
): Promise<ClipAnalysisResult> {
  const abs = assetPath(projectId, file);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new HttpError(404, `No media file "${file}" in this film.`);
  }
  if (!force) {
    const cached = await readClipCache<CachedClipAnalysis>(projectId, file, CLIP_ANALYSIS_KIND);
    if (cached && cached.data.sourceMtimeMs === stat.mtimeMs) return cached.data;
  }
  const a = analyzeClip(abs);
  if (!a)
    throw new HttpError(422, `Couldn't analyze "${file}" (ffmpeg/ffprobe missing, or the file couldn't be read).`);
  const data: CachedClipAnalysis = { ...a, file, sourceMtimeMs: stat.mtimeMs, computedAt: new Date().toISOString() };
  await writeClipCache(projectId, file, CLIP_ANALYSIS_KIND, data);
  return data;
}

export interface SuggestedTrim {
  id: string;
  reason: string;
  fromSrcFrame: number; // the clip's current out point, in its own source fps
  toSrcFrame: number; // the proposed new out point (analyze_clip's settleFrame), same grid
  applied: boolean;
}
export interface SuggestedSpeedChange {
  id: string;
  reason: string;
  speed: number;
  applied: boolean;
}
export interface SuggestCutsResult {
  rev: number;
  timeline: string[];
  trims: SuggestedTrim[];
  speedChanges: SuggestedSpeedChange[];
}

// Turns analyze_clip's findings into edit_timeline's own ops - never a second write path. Previews by default
// (dryRun: true): nothing is applied, trims and speed changes are just listed, each with its own reason. With
// dryRun: false, tail trims are applied; a speed change is only applied if applySpeedChanges is also true - a
// speed-up never happens without someone explicitly asking for it. Review every item in a batch before asking for
// dryRun: false - this is approximate even within its narrow claim (see the module comment above).
export async function suggestCuts(
  projectId: string,
  {
    items,
    dryRun = true,
    applySpeedChanges = false,
    baseRev,
    label,
  }: { items?: string[]; dryRun?: boolean; applySpeedChanges?: boolean; baseRev: number; label?: string },
): Promise<SuggestCutsResult> {
  const t = await loadTimeline(projectId);
  const m = mainTrack(t);
  if (!m) throw new HttpError(400, "This film has no main track yet.");
  const targets = items?.length ? items.map(id => requireItem(t, id)) : itemsOn(t, m.id);
  const trims: SuggestedTrim[] = [];
  const speedChanges: SuggestedSpeedChange[] = [];
  const ops: EditOp[] = [];
  for (const it of targets) {
    if (it.type !== "video" || !it.file) continue;
    const a = await analyzeClipForClaude(projectId, it.file);
    const sp = it.speed || 1;
    if (a.settleAt != null && a.settleAt > it.in + 1e-6 && a.settleAt < it.out - 1e-6) {
      const trimTimelineAt = r3(it.start + (a.settleAt - it.in) / sp);
      if (trimTimelineAt < end(it) - 1e-6) {
        trims.push({
          id: it.id,
          reason: `${clipLabel(t, it)}'s source settles at src frame ${a.settleSrcFrame} of src f${a.srcFrames} (${a.fps}fps) - the rest of what's used looks still.`,
          fromSrcFrame: secondsToFrames(it.out, a.fps),
          toSrcFrame: a.settleSrcFrame!,
          applied: !dryRun,
        });
        if (!dryRun) ops.push({ op: "trim", id: it.id, edge: "right", srcFrame: a.settleSrcFrame! });
      }
    }
    if (a.playsSlow) {
      const speed =
        Math.round(Math.min(2.5, Math.max(1, a.srcFrames / Math.max(1, a.settleSrcFrame ?? a.srcFrames))) * 100) / 100;
      const applied = !dryRun && applySpeedChanges && speed > 1;
      speedChanges.push({
        id: it.id,
        reason: `${clipLabel(t, it)}'s motion settles ${Math.round(a.playsSlowConfidence * 100)}% of the way before the end - it may have been played slow.`,
        speed,
        applied,
      });
      if (applied) ops.push({ op: "set", id: it.id, fields: { speed } });
    }
  }
  if (!ops.length) return { rev: t.rev ?? 0, timeline: timelineView(t, fpsOf(projectId)), trims, speedChanges };
  const r = await applyOps(projectId, baseRev, ops, label || "Suggested cuts");
  return { ...r, trims, speedChanges };
}

// Approval and rejection. Claude can reject a sound (with a reason) or leave it a flagged
// draft; it can never approve one - that's a person's call alone, enforced here, not just by convention. A rejection is
// recorded the same place a picture or clip's already is (the outcomes table - kind "rejected", itemKind
// "sound"), so it shows up in Making's top-reject-reasons stats alongside everything else, no parallel table.
// No fixed reason list yet (shared/reject.ts's REJECT_REASONS is picture/clip-specific, and nothing renders a
// sound reason chip yet to constrain to): any short string is accepted as-is.
export async function setSoundStatus(
  projectId: string,
  {
    itemId,
    status,
    reason,
    by,
  }: { itemId: string; status: "approved" | "rejected"; reason?: string; by: "human" | "claude" },
) {
  if (by === "claude" && status === "approved")
    throw new HttpError(403, "Claude can reject or flag a sound, but only the user can approve one.");
  const { t, result: it } = await saveEditChange(projectId, by, tl => {
    const item = requireItem(tl, itemId);
    if (item.type !== "audio") throw new HttpError(400, `"${itemId}" isn't a sound.`);
    item.status = status;
    return { result: item, label: `${status === "approved" ? "Approved" : "Rejected"} ${clipLabel(tl, item)}` };
  });
  if (status === "rejected")
    await insertOutcome({
      film: projectId,
      itemKind: "sound",
      itemId,
      file: it.file ?? null,
      kind: "rejected",
      reason: reason || null,
      mock: MOCK,
    });
  return { item: itemById(t, itemId), rev: t.rev };
}

// ---------- get_sound / run_sound_pass ----------
// A scene's resolved ambience: the scene-level override if it has one, else the location's own default.
function resolvedAmbience(loc: Location | undefined, scene: string | null): string | null {
  if (!loc) return null;
  if (scene && loc.sceneAmbience && loc.sceneAmbience[scene] != null) return loc.sceneAmbience[scene];
  return loc.ambience ?? null;
}
// Everything one pass over the sound needs in one call: the Sound field, the cut's scenes (consecutive
// main-track clips sharing a scene tag and the *main* location their shot's location resolves to - an
// angle's `set` chain followed to its root, so different camera angles of the same room stay one scene -
// each scene carrying that main location's resolved ambience), each clip's kept range, its lines, and its
// existing sounds (role/status/tie/prompt/flag) - plus any sound that's lost its clip.
export async function getSound(projectId: string) {
  const p = await loadProject(projectId);
  const t = await loadTimeline(projectId);
  const main = mainTrack(t);
  const onMain = main ? itemsOn(t, main.id) : [];
  const shotById = new Map(p.shots.map(s => [String(s.id), s]));
  interface SoundScene {
    scene: string | null;
    location: string | null;
    ambience: string | null;
    clips: {
      clipId: string;
      shotId: string | number | null;
      start: number;
      end: number;
      lines: { speaker: string; text: string; off: boolean }[];
      sounds: {
        id: string;
        role?: string;
        status?: string;
        tie?: { to: string; offset: number } | null;
        prompt?: string;
        flag?: string | null;
      }[];
    }[];
  }
  const scenes: SoundScene[] = [];
  let current: SoundScene | null = null;
  for (const clip of onMain) {
    const shot: Shot | undefined = clip.shotId != null ? shotById.get(String(clip.shotId)) : undefined;
    const scene = shot?.scene ?? null,
      loc = setRoot(p.locations, shot?.loc ?? null);
    if (!current || current.scene !== scene || current.location !== loc) {
      const locRow: Location | undefined = loc ? p.locations.find(l => l.id === loc) : undefined;
      current = { scene, location: loc, ambience: resolvedAmbience(locRow, scene), clips: [] };
      scenes.push(current);
    }
    const lines = shot ? spokenLines(p, shot.vo).map(l => ({ speaker: l.speaker, text: l.text, off: l.off })) : [];
    const sounds = t.items
      .filter(i => i.type === "audio" && i.tie && i.tie.to === clip.id)
      .map(i => ({ id: i.id, role: i.role, status: i.status, tie: i.tie, prompt: i.prompt, flag: i.flag }));
    current.clips.push({
      clipId: clip.id,
      shotId: clip.shotId ?? null,
      start: clip.start,
      end: end(clip),
      lines,
      sounds,
    });
  }
  const orphaned = t.items
    .filter(i => i.type === "audio" && i.orphan)
    .map(i => ({ id: i.id, role: i.role, prompt: i.prompt, flag: i.flag }));
  return { sound: p.sound || "", scenes, orphaned };
}

// The automatable part of the sound pass: one room bed per scene from its resolved
// ambience, and one scene's dialogue generated per scene tag - both deterministic from data already on the
// film, unlike effects, which need Claude to actually look at frames and decide what's happening (left to its
// own render_frames / generate_sound_effect_draft / place_sound_at_frame loop, using the fresh get_sound this
// returns to see what's left). Refuses up front if the Sound field is empty; never regenerates a scene's room
// or a shot's dialogue that's already there, so calling this again is safe.
export async function runSoundPass(projectId: string) {
  const p = await loadProject(projectId);
  if (!String(p.sound || "").trim())
    throw new HttpError(400, "Set the film's Sound field first (set_film) before running the sound pass.");
  const before = await getSound(projectId);
  const rooms: { scene: string | null; item: EditItem }[] = [];
  const dialogue: { item: EditItem; position: string; speaker: string; shotId: string | number }[] = [];
  const dialogueIssues: { scene: string; error: string }[] = [];
  const skippedDialogue: { speaker: string; text: string; reason: string }[] = [];
  for (const scene of before.scenes) {
    if (!scene.clips.length) continue;
    const firstClip = scene.clips[0];
    const hasRoom = scene.clips.some(c => c.sounds.some(s => s.role === "room"));
    if (scene.ambience && !hasRoom) {
      const r = await addSfx(projectId, {
        text: scene.ambience,
        kind: "room",
        at: firstClip.start,
        tieTo: firstClip.clipId,
        claudeDraft: true,
      });
      rooms.push({ scene: scene.scene, item: r.item! }); // just created and read back by the same id, moments ago
    }
    const needsDialogue = scene.clips.some(c => c.lines.length && !c.sounds.some(s => s.role === "voice"));
    if (!needsDialogue) continue;
    if (!scene.scene) {
      // No scene tag to generate against (generate_dialogue_draft keys on it) - reported, not guessed at.
      for (const c of scene.clips)
        for (const l of c.lines)
          if (!c.sounds.some(s => s.role === "voice"))
            skippedDialogue.push({ speaker: l.speaker, text: l.text, reason: "shot has no scene tag" });
      continue;
    }
    try {
      const r = await generateDialogueDraft(projectId, { scene: scene.scene });
      dialogue.push(...r.placed);
      skippedDialogue.push(...r.skipped);
    } catch (e) {
      dialogueIssues.push({ scene: scene.scene, error: errorText(e) });
    }
  }
  return { rooms, dialogue, dialogueIssues, skippedDialogue, sound: await getSound(projectId) };
}

// ---------- fit_audio (lining a voiceover line up with where a clip actually speaks it) ----------
// Darkroom has no real record of when in a clip a line is spoken — only a words-per-second feasibility estimate
// (shared/clips.ts secondsNeeded) used by the plan check, nothing frame-accurate. So this is a dumb executor, not
// a decision-maker: Claude looks first (render_frame/render_frames/render_clip) to find where the mouth actually
// moves, decides the fix, and this only ever applies exactly what it's told — stretch (pitch kept at render,
// shared/edit.ts's EditItem.speed), trim silence off either end, split into pieces (each then movable with
// edit_timeline), or slow the clip itself. One batch, one revision, one labeled history entry, the same guarantees
// as edit_timeline.
const AUDIO_STRETCH_MIN = 0.8,
  AUDIO_STRETCH_MAX = 1.25;
export interface AudioFit {
  stretch?: number; // a new speed for the audio item, clamped to 0.8-1.25
  trimSilence?: { start?: number; end?: number }; // seconds of silence to cut off the item's own start/end
  splitAt?: number[]; // absolute timeline times to split the audio item at; each piece keeps its position
  clipSpeed?: { id: string; speed: number }; // also change a clip's own speed, in the same write
}

// Real in-between frames for a clip slowed past the point where ffmpeg repeating frames would show as stutter,
// instead of the default order's first fix (slow the clip a little, never speed up the
// voice) leaving it looking like quicksand. The original file is never touched - a new derived asset, parallel
// to how a matte-swapped clip keeps its own original (playbook §4.7): buildRenderArgs stands in for it at
// render time while `speed` still matches what it was generated for (normalizeEdit already clears a stale one).
// Best-effort: the speed change fit_audio was actually asked for always applies regardless of whether this
// succeeds - a failure here is reported back on the result, never silently swallowed, but never blocks it.
const INTERPOLATE_BELOW_SPEED = 0.9;
// fal's response carries no cost or compute-time field (checked against the live API) - billed per
// compute second with no published relationship to clip length, so this is a deliberately conservative upfront
// estimate for the budget check and the generation record, never a measured truth.
const ESTIMATED_COMPUTE_SECONDS_PER_OUTPUT_SECOND = 3;
async function interpolateClip(projectId: string, clip: EditItem): Promise<string | null> {
  if (!clip.file) return null;
  const src = assetPath(projectId, clip.file);
  if (!fs.existsSync(src)) return null;
  const p = await loadProject(projectId);
  const estimatedCost = r3(
    INTERPOLATION.rife.price * Math.max(1, len(clip)) * ESTIMATED_COMPUTE_SECONDS_PER_OUTPUT_SECOND,
  );
  assertBudget(p, estimatedCost, "frame interpolation");
  const started = Date.now();
  const buffer = fs.readFileSync(src);
  const genParams = { speed: clip.speed, estimatedCost };
  try {
    const r = await fal.interpolate({
      video: { buffer, mime: "video/mp4" },
      projectId,
      purpose: "interpolate for slow motion",
    });
    const rel = await saveAsset(projectId, "edit", `interp_${path.parse(clip.file).name}`, {
      buffer: r.buffer,
      mime: "video/mp4",
    });
    await mutate(
      projectId,
      (q: Film) => {
        recordGeneration(q, {
          kind: "interpolate",
          itemId: clip.id,
          mode: "new",
          prompt: `${clip.speed}x slow motion`,
          provider: "fal",
          model: INTERPOLATION.rife.id,
          params: genParams,
          refs: [],
          cost: estimatedCost,
          note: `frame interpolation for ${clip.speed}x slow motion`,
          started,
          output: { file: rel, buffer: r.buffer },
          requestId: null,
        });
      },
      { touch: false },
    ).catch(() => {});
    return rel;
  } catch (e) {
    await mutate(
      projectId,
      (q: Film) => {
        recordFailedGeneration(q, {
          kind: "interpolate",
          itemId: clip.id,
          mode: "new",
          prompt: `${clip.speed}x slow motion`,
          provider: "fal",
          model: INTERPOLATION.rife.id,
          params: genParams,
          started,
          error: errorText(e),
          requestId: e instanceof ProviderError ? e.requestId : null,
        });
      },
      { touch: false },
    ).catch(() => {});
    throw e;
  }
}

export async function fitAudio(projectId: string, baseRev: number, itemId: string, fix: AudioFit, label: string) {
  if (!fix.stretch && !fix.trimSilence && !fix.splitAt?.length && !fix.clipSpeed)
    throw new HttpError(400, "Give at least one fix: stretch, trimSilence, splitAt or clipSpeed.");
  // The real, authoritative conflict check is writeEditDoc's own (atomic, names what changed), below.
  const t = await loadTimeline(projectId);
  const it = requireItem(t, itemId);
  if (it.type !== "audio") throw new HttpError(400, `${clipLabel(t, it)} isn't an audio item.`);

  let interpolationError: string | undefined;
  if (fix.clipSpeed) {
    const clip = requireItem(t, fix.clipSpeed.id);
    clip.speed = Math.max(0.25, Math.min(4, Number(fix.clipSpeed.speed)));
    if (clip.type === "video" && clip.speed < INTERPOLATE_BELOW_SPEED) {
      try {
        const rel = await interpolateClip(projectId, clip);
        if (rel) clip.interpolated = { file: rel, from: clip.file!, speed: clip.speed };
      } catch (e) {
        interpolationError = errorText(e);
      }
    }
  }
  if (fix.trimSilence?.start) trimEdge(t, it, "left", it.start + Number(fix.trimSilence.start));
  if (fix.trimSilence?.end) trimEdge(t, it, "right", end(it) - Number(fix.trimSilence.end));
  if (fix.stretch) it.speed = Math.max(AUDIO_STRETCH_MIN, Math.min(AUDIO_STRETCH_MAX, Number(fix.stretch)));
  const newIds: string[] = [];
  if (fix.splitAt?.length)
    for (const at of [...fix.splitAt].sort((a, b) => a - b)) {
      const r = splitItem(t, it, Number(at));
      if (r) newIds.push(r.id);
    }

  normalizeEdit(t);
  t.rev = await writeEditDoc(projectId, t, { baseRev, by: "claude", label });
  return {
    rev: t.rev,
    item: itemById(t, itemId),
    newItems: newIds,
    timeline: timelineView(t, fpsOf(projectId)),
    interpolationError,
  };
}

// Start over from the shots (uploads, voiceovers and chosen voices stay in the library).
export async function reset(projectId: string) {
  // Chosen voices now live on the character, untouched by resetting the Edit document - but a film that's never
  // had its Edit document read since voices moved onto the character could still have its legacy voices sitting unmigrated
  // right here, about to be discarded. Make sure that's already happened before reading `old` below.
  await loadTimeline(projectId, { build: false });
  const old: EditFile | null = await readEditDoc<EditFile>(projectId);
  const t = await buildDefault(projectId);
  if (old) t.media = old.media || [];
  t.rev = await writeEditDoc(projectId, t, {
    baseRev: (old && old.rev) ?? 0,
    by: "human",
    label: "Reset to default",
  });
  return getEdit(projectId);
}

// ---------- adding media ----------
// The file arrives as raw bytes (POST /api/projects/:id/edit/upload, see index.ts): videos can be hundreds of MB.
const EXT_BY_MIME: Record<string, string> = {
  "video/quicktime": ".mov",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/ogg": ".ogg",
  "audio/flac": ".flac",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};
const MAX_UPLOAD = 2 * 1024 ** 3;
export async function receiveMedia(projectId: string, req: IncomingMessage) {
  await loadProject(projectId);
  const mime = String(req.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const ext = EXT_BY_MIME[mime];
  if (!ext)
    throw new HttpError(
      400,
      `Darkroom can't use ${mime || "that kind of file"} yet. Use MP4/MOV video, MP3/WAV/M4A audio, or a PNG/JPG picture.`,
    );
  if (Number(req.headers["content-length"] || 0) > MAX_UPLOAD) throw new HttpError(413, "That file is over 2 GB.");
  const original = decodeURIComponent(String(req.headers["x-filename"] || "media"));
  const dir = ensureDir(assetPath(projectId, "edit"));
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  let rel = `edit/${slug(original.replace(/\.[^.]+$/, ""), 40)}_${stamp}${ext}`;
  for (let n = 2; fs.existsSync(path.join(dir, path.basename(rel))); n++)
    rel = rel.replace(/(-\d+)?(\.\w+)$/, `-${n}$2`);
  await pipeline(req, fs.createWriteStream(path.join(dir, path.basename(rel))));
  await fileAsset(projectId, rel);
  const type: ItemType = mime.startsWith("audio/") ? "audio" : mime.startsWith("image/") ? "image" : "video";
  const name = original.replace(/\.[^.]+$/, "");
  const { t, result: entry } = await saveEditChange(projectId, "human", tl => ({
    result: addMedia(projectId, tl, rel, type, name, "upload"),
    label: `Added "${name}"`,
  }));
  return { media: entry, library: await library(projectId, t), rev: t.rev };
}

// ---------- voiceover ----------
// The film's spoken lines, from each shot's voiceover box ("GUARD: "Stop." / PRISONER: "Then say it."), with who says
// each one when the name matches a character. Parsed by shared/clips.ts's own spokenLines, the same reading a clip's
// own motion prompt gets (compose.ts), so a name or an "(off)" mark behaves identically in both places.
export interface VoiceLine {
  shotId: string | number;
  n: number;
  speaker: string;
  charId: string | null;
  text: string;
  off: boolean; // written "(off)": heard here, but the speaker isn't the one seen in this shot
}
export async function voiceLines(projectId: string): Promise<VoiceLine[]> {
  const p = await loadProject(projectId);
  const out: VoiceLine[] = [];
  p.shots.forEach((s, i) => {
    for (const line of spokenLines(p, s.vo)) out.push({ shotId: s.id, n: i + 1, ...line });
  });
  return out;
}

export async function voices(search = "") {
  if (!eleven.ready()) throw new HttpError(409, eleven.NO_KEY);
  const mine = await eleven.myVoices();
  const library = search.trim() ? await eleven.searchLibrary(search.trim()) : [];
  return { mine, library: library.filter(v => !mine.some(m => m.id === v.id)), usage: await eleven.usage() };
}

// Give a character a real ElevenLabs voice (voices belong to the character, not the Edit timeline). A
// library voice is added to the account first, so it can speak. Writes straight to the film document (ttsVoice),
// the same field a plan's set_character can set - this is the Edit page's Voice tab path, and the new
// POST /cast/:charId/voice route both call it.
export async function setVoice(projectId: string, charId: string, v: { id: string; name: string; owner?: string }) {
  const id = v.owner ? (await eleven.addFromLibrary(v.owner, v.id, v.name)).id : v.id;
  const ttsVoice = { id, name: v.name };
  const p = await mutate(projectId, p => {
    if (charId === MAIN) {
      p.character.ttsVoice = ttsVoice;
      return;
    }
    const c = (p.cast || []).find(x => x.id === charId);
    if (c) {
      c.ttsVoice = ttsVoice;
      return;
    }
    // Not a real character: a legacy speaker (the Voice tab's own row key for a line the cast has no match for,
    // e.g. "name:Narrator"). There's nowhere on a character to put this, so it lives on the film itself instead.
    p.legacyVoices = { ...(p.legacyVoices || {}), [charId]: ttsVoice };
  });
  return { voices: deriveVoices(p) };
}

export async function makeVoice(
  projectId: string,
  {
    text,
    voice,
    model,
    stability,
    shotId,
  }: { text: string; voice: string; model?: string; stability?: number; shotId?: string | number | null },
) {
  text = String(text || "").trim();
  if (!text) throw new HttpError(400, "Type the line to say first.");
  if (text.length > VOICE.maxChars)
    throw new HttpError(400, `That's over ${VOICE.maxChars} characters. Split it into shorter lines.`);
  if (!eleven.ready()) throw new HttpError(409, eleven.NO_KEY);
  if (!voice) throw new HttpError(400, "Pick a voice first.");
  const use = VOICE.models.some(m => m.id === model) ? (model as string) : VOICE.model;
  const r = await eleven.speak(projectId, { text, voice, model: use, stability: Number(stability ?? 0.5) });
  const rel = await saveAsset(projectId, "edit", `vo_${slug(text, 24)}`, {
    buffer: r.buffer,
    mime: r.mime.includes("wav") ? "audio/wav" : "audio/mpeg",
  });
  const label = `VO: ${text.slice(0, 40)}${text.length > 40 ? "…" : ""}`;
  const { t, result: entry } = await saveEditChange(projectId, "human", tl => ({
    result: addMedia(projectId, tl, rel, "audio", label, "vo", { voice, text, shotId: shotId ?? null }),
    label,
  }));
  return {
    media: entry,
    library: await library(projectId, t),
    usage: await eleven.usage().catch(() => null),
    rev: t.rev,
  };
}

// ---------- dialogue: one scene, split by speaker ----------
// Groups lines so each ElevenLabs call stays inside its real limits (checked against the live API: 2,000
// characters total across inputs[].text, at most 10 unique voice ids) - a scene that doesn't fit becomes
// consecutive calls instead of one that fails.
export function chunkDialogue<T extends { text: string; voiceId: string }>(items: T[]): T[][] {
  const chunks: T[][] = [];
  let cur: T[] = [],
    curChars = 0;
  let curVoices = new Set<string>();
  for (const it of items) {
    const overChars = curChars + it.text.length > eleven.DIALOGUE_MAX_CHARS;
    const overVoices = !curVoices.has(it.voiceId) && curVoices.size + 1 > eleven.DIALOGUE_MAX_VOICES;
    if (cur.length && (overChars || overVoices)) {
      chunks.push(cur);
      cur = [];
      curChars = 0;
      curVoices = new Set();
    }
    cur.push(it);
    curChars += it.text.length;
    curVoices.add(it.voiceId);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

interface PendingLine {
  shot: Shot;
  clip: EditItem;
  text: string; // as written in vo, tags and all - exactly what's sent to ElevenLabs
  voiceId: string;
  speaker: string;
}
// One scene's exchange, generated in as few calls as its length allows and cut back into one item per line, tied
// under its own shot at the shot's start. A first draft only: Claude is expected to check it with render_frames
// and adjust the tie/start with edit_timeline afterward, the same as any other placement in this feature.
export async function generateDialogueDraft(projectId: string, { scene }: { scene: string }) {
  const sceneTag = String(scene || "").trim();
  if (!sceneTag) throw new HttpError(400, "Give a scene to generate dialogue for.");
  if (!eleven.ready()) throw new HttpError(409, eleven.NO_KEY);
  const p = await loadProject(projectId);
  const sceneShots = p.shots.filter(s => s.scene === sceneTag);
  if (!sceneShots.length) throw new HttpError(404, `No shot has the scene "${sceneTag}".`);
  const t = await loadTimeline(projectId);
  const onMain = itemsOn(t, mainTrack(t).id);
  const skipped: { shotId: string | number; speaker: string; text: string; reason: string }[] = [];
  // A shot can still carry a scene tag in the plan after a shot is cut from the edit - getSound already only
  // ever walks onMain for exactly this reason. This used to throw for the whole scene the moment any one shot
  // wasn't on the main track (found on a real film: several clips cut from the edit, still tagged
  // "night", refused every line in that scene). Skip just that shot's own lines instead.
  const pairs = sceneShots.flatMap(s => {
    const clip = onMain.find(i => String(i.shotId) === String(s.id));
    if (!clip) {
      for (const line of spokenLines(p, s.vo))
        skipped.push({
          shotId: s.id,
          speaker: line.speaker,
          text: line.text,
          reason: "shot isn't on the main track right now (cut from the edit)",
        });
      return [];
    }
    return [{ shot: s, clip }];
  });
  pairs.sort((a, b) => a.clip.start - b.clip.start);

  const pending: PendingLine[] = [];
  for (const { shot, clip } of pairs) {
    for (const line of spokenLines(p, shot.vo)) {
      const c = line.charId ? charById(p, line.charId) : null;
      if (!c) {
        skipped.push({ shotId: shot.id, speaker: line.speaker, text: line.text, reason: "no matching cast member" });
        continue;
      }
      if (!c.ttsVoice)
        throw new HttpError(
          409,
          `${nameOf(c)} has no voice set yet — set one first (list_voices then set_character, or the Edit page's Voice tab) before generating this scene's dialogue.`,
        );
      pending.push({ shot, clip, text: line.text, voiceId: c.ttsVoice.id, speaker: line.speaker });
    }
  }
  if (!pending.length)
    throw new HttpError(400, `No spoken lines with a matched, voiced speaker in scene "${sceneTag}".`);

  const chunks = chunkDialogue(pending);
  const started = Date.now();
  const placed: { item: EditItem; position: string; speaker: string; shotId: string | number }[] = [];

  for (const chunk of chunks) {
    let r;
    try {
      r = await eleven.dialogueWithTimestamps(projectId, {
        inputs: chunk.map(x => ({ text: x.text, voiceId: x.voiceId })),
        model: VOICE.model,
      });
    } catch (e) {
      await mutate(
        projectId,
        (q: Film) => {
          recordFailedGeneration(q, {
            kind: "dialogue",
            itemId: "draft",
            mode: "new",
            prompt: chunk.map(x => `${x.speaker}: ${x.text}`).join(" / "),
            provider: "elevenlabs",
            model: VOICE.model,
            params: { lines: chunk.length, chars: chunk.reduce((n, x) => n + x.text.length, 0) },
            started,
            error: errorText(e),
            requestId: e instanceof ProviderError ? e.requestId : null,
          });
        },
        { touch: false },
      ).catch(() => {});
      throw e;
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-dialogue-"));
    const chunkFile = path.join(tmpDir, "chunk.mp3");
    fs.writeFileSync(chunkFile, r.buffer);
    try {
      for (const line of r.lines) {
        const src = chunk[line.dialogueInputIndex];
        if (!src) continue;
        const outFile = path.join(tmpDir, `line-${line.dialogueInputIndex}.mp3`);
        if (!trimAudioFile(chunkFile, line.startTimeSeconds, line.endTimeSeconds, outFile))
          throw new HttpError(502, "Couldn't cut one of the dialogue lines out of ElevenLabs' reply.");
        const buffer = fs.readFileSync(outFile);
        const label = `VO: ${src.speaker}: ${src.text.slice(0, 30)}${src.text.length > 30 ? "…" : ""}`;
        const rel = await saveAsset(projectId, "edit", `vo_${slug(src.text, 24)}`, { buffer, mime: "audio/mpeg" });
        const pr = probe(assetPath(projectId, rel));
        if (pr.dur == null) throw new HttpError(502, "A cut dialogue line came back with no readable length.");
        const { t: tt, result: it } = await saveEditChange(projectId, "claude", tl => {
          addMedia(projectId, tl, rel, "audio", label, "vo", { text: src.text, shotId: src.shot.id });
          const start = r3(src.clip.start);
          const trackId = freeTrack(tl, "audio", start, pr.dur!, [], null);
          if (trackById(tl, trackId)?.main)
            throw new Error("Internal error: a dialogue line tried to land on the main track.");
          const item: EditItem = {
            id: newId(tl),
            track: trackId,
            type: "audio",
            file: rel,
            name: label,
            shotId: src.shot.id,
            start,
            in: 0,
            out: r3(pr.dur!),
            speed: 1,
            volume: 1,
            fadeIn: 0,
            fadeOut: 0,
            opacity: 1,
            scale: 1,
            x: 0,
            y: 0,
            srcDur: pr.dur,
            hasAudio: true,
            role: "voice",
            status: "draft",
            prompt: src.text,
            words: line.words,
            tie: { to: src.clip.id, offset: 0 },
          };
          tl.items.push(item);
          return { result: item, label: `Dialogue line placed ${clipLabel(tl, item)}: "${src.speaker}"` };
        });
        await mutate(
          projectId,
          (q: Film) => {
            recordGeneration(q, {
              kind: "dialogue",
              itemId: it.id,
              mode: "new",
              prompt: src.text,
              provider: "elevenlabs",
              model: VOICE.model,
              params: { voiceId: src.voiceId, chars: src.text.length },
              refs: [],
              cost: 0,
              note: `dialogue: ${src.speaker} (${src.text.length} chars)`,
              started,
              output: { file: rel, buffer },
              requestId: r.requestId,
            });
          },
          { touch: false },
        ).catch(() => {});
        placed.push({ item: it, position: clipLabel(tt, it), speaker: src.speaker, shotId: src.shot.id });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  return { placed, skipped, usage: await eleven.usage().catch(() => null) };
}

// ---------- Claude's audio drafts ----------
// Claude can generate an ElevenLabs voiceover line and place it as a first draft on the film's own audio tracks —
// never the main video track, and always labelled (claudeDraft: true on the item) so a person can see at a glance
// it's a draft. They edit, move or delete it exactly like any other clip; this is never the final placement.
// Sound effects/room beds used to have their own branch here too; they're unified into addSfx below
// now, which does the same job with the real rules this feature adds (model_id, explicit prompt_influence, the
// too-long-for-its-clip refusal) - generate_sound_effect_draft calls that directly, with claudeDraft: true.
export interface AudioDraftRequest {
  text: string;
  voice: string; // an ElevenLabs voice id from editor.voices()
  model?: string;
  stability?: number;
  shotId?: string | number | null; // lines the draft up under this shot's place on the main track
  start?: number; // timeline seconds; overrides shotId's position
}

// A circuit breaker on any agent-initiated ElevenLabs spend (mirrors assertBudget's dollar-budget check
// elsewhere): refuse once the month's characters are almost gone, so a looping or misprompted session can't burn
// through the whole plan before anyone notices. Best-effort: if the usage check itself fails, generation still
// runs (the same "usage is informational, never blocking on its own failure" choice makeVoice already makes).
const USAGE_GUARD_MARGIN = 0.9;
async function assertUsageHeadroom() {
  const plan = await eleven.usage().catch(() => null);
  if (plan && plan.limit > 0 && plan.used / plan.limit >= USAGE_GUARD_MARGIN)
    throw new HttpError(
      409,
      `This month's ElevenLabs characters are almost gone (${plan.used}/${plan.limit}). Raise the plan or wait for it to reset before generating more audio.`,
    );
}

export async function makeAudioDraft(projectId: string, req: AudioDraftRequest) {
  const text = String(req.text || "").trim();
  if (!text) throw new HttpError(400, "Type the line to say first.");
  if (!eleven.ready()) throw new HttpError(409, eleven.NO_KEY);
  await assertUsageHeadroom();

  // ElevenLabs calls never left a generations row at all, success or failure — spend here is tracked by
  // the character-usage guard above, not addSpend, so cost is always 0 (recordGeneration still runs it through the
  // one funnel the "addSpend only from recordGeneration" test guards; a $0 line is a no-op on the dollar ledger).
  const started = Date.now();
  if (text.length > VOICE.maxChars)
    throw new HttpError(400, `That's over ${VOICE.maxChars} characters. Split it into shorter lines.`);
  if (!req.voice) throw new HttpError(400, "Pick a voice first (see list_voices).");
  const use = VOICE.models.some(m => m.id === req.model) ? (req.model as string) : VOICE.model;
  const genParams = { voice: req.voice, stability: Number(req.stability ?? 0.5), chars: text.length };
  let buffer: Buffer, mime: string, requestId: string | null, words: { text: string; start: number; end: number }[];
  try {
    // With ElevenLabs' own word timing kept on the item, not just the audio — fit_audio and a
    // future caption can read exactly when each word lands, through get_edit, instead of guessing from a
    // words-per-second estimate.
    const r = await eleven.speakWithWords(projectId, {
      text,
      voice: req.voice,
      model: use,
      stability: Number(req.stability ?? 0.5),
    });
    buffer = r.buffer;
    mime = r.mime;
    requestId = r.requestId;
    words = r.words;
  } catch (e) {
    await mutate(
      projectId,
      (q: Film) => {
        recordFailedGeneration(q, {
          kind: "voiceover",
          itemId: "draft",
          mode: "new",
          prompt: text,
          provider: "elevenlabs",
          model: use,
          params: genParams,
          started,
          error: errorText(e),
          requestId: e instanceof ProviderError ? e.requestId : null,
        });
      },
      { touch: false },
    ).catch(() => {});
    throw e;
  }
  const label = `VO: ${text.slice(0, 40)}${text.length > 40 ? "…" : ""}`;
  const rel = await saveAsset(projectId, "edit", `vo_${slug(text, 24)}`, {
    buffer,
    mime: mime.includes("wav") ? "audio/wav" : "audio/mpeg",
  });
  // A freshly generated file must have a real, readable length: a null duration here (ffprobe missing, or the file
  // itself corrupt/empty) must never fall back to a guessed length and be placed as if it were a normal draft —
  // that would silently truncate real audio at render time with nothing telling Claude or anyone it happened.
  const pr = probe(assetPath(projectId, rel));
  if (pr.dur == null)
    throw new HttpError(
      502,
      "Couldn't read the generated audio's length; the file may be corrupt. Nothing was placed.",
    );
  const length = pr.dur;

  const { t, result } = await saveEditChange(projectId, "claude", tl => {
    const entry = addMedia(projectId, tl, rel, "audio", label, "vo", {
      voice: req.voice,
      text,
      shotId: req.shotId ?? null,
    });

    // Role, not track name, carries the meaning now - any free audio track will do; the
    // item's own role: "voice" (set below) is what says what this is.
    const preferred = tl.tracks.find(tr => tr.kind === "audio");
    if (!preferred) throw new Error("No audio track: this film's timeline has none.");

    let startAt: number;
    if (req.start != null) startAt = Math.max(0, Number(req.start));
    else {
      const main = mainTrack(tl);
      const onMain =
        req.shotId != null && main
          ? itemsOn(tl, main.id).find(i => String(i.shotId) === String(req.shotId))
          : undefined;
      if (req.shotId != null && !onMain)
        // The one thing this tool must never do: if the shot isn't in the cut right now, placing the draft
        // "somewhere" (the end of the track, say) would silently detach it from the shot it's meant to go
        // under. Refuse instead, so Claude re-reads the cut and either asks for a real time or picks a shot
        // that's actually there.
        throw new HttpError(
          409,
          `Shot ${req.shotId} isn't on the main track right now, so there's nowhere to line this draft up under it. Call get_edit to see the current cut, then either give a shot that's in it or an explicit start time.`,
        );
      if (onMain) startAt = onMain.start;
      else {
        const onPreferred = itemsOn(tl, preferred.id);
        startAt = onPreferred.length ? end(onPreferred[onPreferred.length - 1]) : 0;
      }
    }

    const trackId = freeTrack(tl, "audio", startAt, length, [], preferred.id);
    // Absolute: Claude's drafts are audio clips only, and freeTrack only ever hands back an audio (never main)
    // track. This stays even if that guarantee ever changes, because placing anything of Claude's on the main
    // track is the one thing this feature must never do.
    if (trackById(tl, trackId)?.main)
      throw new Error("Internal error: an audio draft tried to land on the main track.");

    const it: EditItem = {
      id: newId(tl),
      track: trackId,
      type: "audio",
      file: rel,
      name: label,
      shotId: req.shotId ?? null,
      start: r3(startAt),
      in: 0,
      out: r3(length),
      speed: 1,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      opacity: 1,
      scale: 1,
      x: 0,
      y: 0,
      srcDur: pr.dur,
      hasAudio: true,
      thumb: null,
      claudeDraft: true,
      role: "voice",
      status: "draft",
      prompt: text,
      words,
    };
    tl.items.push(it);
    return { result: { entry, it }, label: `Voiceover draft placed ${clipLabel(tl, it)}: "${label}"` };
  });
  const { entry, it } = result;

  // The draft is already placed (in the edits store, not the film doc recordGeneration saves with) — a problem
  // recording it must never read back as "the draft wasn't made," so this is best-effort.
  await mutate(
    projectId,
    (q: Film) => {
      recordGeneration(q, {
        kind: "voiceover",
        itemId: entry.id,
        mode: "new",
        prompt: text,
        provider: "elevenlabs",
        model: use,
        params: genParams,
        refs: [],
        cost: 0,
        note: `voiceover draft (${text.length} chars)`,
        started,
        output: { file: rel, buffer },
        requestId,
      });
    },
    { touch: false },
  ).catch(() => {});

  // Full detail for any other caller (tests, a future page use); the MCP tool itself trims this to
  // { item, position, rev } before it ever reaches Claude — never the whole library (it can run to thousands of
  // tokens).
  return {
    item: it,
    position: clipLabel(t, it),
    media: entry,
    library: await library(projectId, t),
    rev: t.rev,
    usage: await eleven.usage().catch(() => null),
  };
}

// Sound effects and room beds: the same provider call and
// placement logic serves the Edit-page's own route (POST /edit/sfx, claudeDraft stays off) and Claude's
// generate_sound_effect_draft tool (claudeDraft: true) alike - one implementation, one set of rules.
// A shot's own place on the main track right now, or null if it isn't currently in the cut - the shared "is this
// shot really there" lookup a placement tool needs before it can tie anything to it.
export async function mainClipForShot(projectId: string, shotId: string | number): Promise<EditItem | null> {
  const t = await loadTimeline(projectId);
  return itemsOn(t, mainTrack(t).id).find(i => String(i.shotId) === String(shotId)) ?? null;
}

const SFX_PROMPT_INFLUENCE: Record<"effect" | "room", number> = { effect: 0.75, room: 0.35 };
export async function addSfx(
  projectId: string,
  {
    text,
    kind,
    at,
    tieTo,
    durationSeconds,
    promptInfluence,
    designed = false,
    claudeDraft = false,
    shotId = null,
  }: {
    text: string;
    kind: "effect" | "room";
    at: number;
    tieTo?: string | null;
    durationSeconds?: number;
    promptInfluence?: number;
    designed?: boolean; // an effect meant to span clips - never refused for outlasting the one it's tied to
    claudeDraft?: boolean; // Claude made this (the generate_sound_effect_draft tool), not entered by hand on the Edit page
    shotId?: string | number | null;
  },
) {
  text = String(text || "").trim();
  if (!text) throw new HttpError(400, "Describe the sound first.");
  if (kind !== "effect" && kind !== "room") throw new HttpError(400, 'kind must be "effect" or "room".');
  if (!eleven.ready()) throw new HttpError(409, eleven.NO_KEY);
  await assertUsageHeadroom();
  if (text.length > VOICE.sfxMaxChars)
    throw new HttpError(400, `That's over ${VOICE.sfxMaxChars} characters. Describe the sound more briefly.`);

  const loop = kind === "room";
  const influence =
    promptInfluence != null ? Math.max(0, Math.min(1, Number(promptInfluence))) : SFX_PROMPT_INFLUENCE[kind];
  // A room bed loops under a whole scene, so it defaults to the longest length ElevenLabs allows; an effect's
  // length comes from the text itself by default (playbook: duration equals the event, not the clip) unless
  // asked for explicitly.
  const dur =
    durationSeconds != null
      ? Math.max(VOICE.sfxMinSeconds, Math.min(VOICE.sfxMaxSeconds, Number(durationSeconds)))
      : loop
        ? VOICE.sfxMaxSeconds
        : undefined;
  const genParams = { durationSeconds: dur ?? null, promptInfluence: influence, loop, chars: text.length };
  const started = Date.now();
  let buffer: Buffer, mime: string, requestId: string | null;
  try {
    const r = await eleven.soundEffect(projectId, { text, durationSeconds: dur, promptInfluence: influence, loop });
    buffer = r.buffer;
    mime = r.mime;
    requestId = r.requestId;
  } catch (e) {
    await mutate(
      projectId,
      (q: Film) => {
        recordFailedGeneration(q, {
          kind,
          itemId: "draft",
          mode: "new",
          prompt: text,
          provider: "elevenlabs",
          model: "eleven_text_to_sound_v3",
          params: genParams,
          started,
          error: errorText(e),
          requestId: e instanceof ProviderError ? e.requestId : null,
        });
      },
      { touch: false },
    ).catch(() => {});
    throw e;
  }
  // A one-shot effect can come back peaking as loud as dialogue (a known bug); a room bed is a steady
  // ambient loop, not a transient, so it's left alone.
  if (kind === "effect") buffer = capPeak(buffer, mime.includes("wav") ? "wav" : "mp3");
  const label = `${kind === "effect" ? "SFX" : "Room"}: ${text.slice(0, 40)}${text.length > 40 ? "…" : ""}`;
  const rel = await saveAsset(projectId, "edit", `${kind}_${slug(text, 24)}`, {
    buffer,
    mime: mime.includes("wav") ? "audio/wav" : "audio/mpeg",
  });
  const pr = probe(assetPath(projectId, rel));
  if (pr.dur == null)
    throw new HttpError(
      502,
      "Couldn't read the generated audio's length; the file may be corrupt. Nothing was placed.",
    );
  // The server measures the attack offset in the file, so start = the frame time minus that offset. Never
  // hand-calculated by a caller.
  const offset = attackOffset(assetPath(projectId, rel));
  const start = Math.max(0, r3(Number(at) - offset));

  // Playbook: an effect's duration is the event, not the clip - refuse one that outlasts the clip it's tied to,
  // rather than place a sound that bleeds into the next cut, unless it's explicitly a designed sound meant to
  // span clips. Checked before saveEditChange: real money was already spent generating it, so this still records
  // a failed generation (nothing usable came of the spend) rather than throwing silently.
  if (kind === "effect" && !designed && tieTo) {
    const preCheck = await loadTimeline(projectId);
    const to = itemById(preCheck, tieTo);
    if (to && pr.dur > len(to)) {
      await mutate(
        projectId,
        (q: Film) => {
          recordFailedGeneration(q, {
            kind,
            itemId: "draft",
            mode: "new",
            prompt: text,
            provider: "elevenlabs",
            model: "eleven_text_to_sound_v3",
            params: genParams,
            started,
            error: `Came back ${pr.dur!.toFixed(1)}s, longer than the ${len(to).toFixed(1)}s clip it's tied to.`,
            requestId,
          });
        },
        { touch: false },
      ).catch(() => {});
      throw new HttpError(
        422,
        `This effect came back ${pr.dur!.toFixed(1)}s long, longer than the ${len(to).toFixed(1)}s clip it's tied to. Ask for a shorter one (durationSeconds), or pass designed: true if it's meant to span clips.`,
      );
    }
  }

  const { t, result: it } = await saveEditChange(projectId, claudeDraft ? "claude" : "human", tl => {
    addMedia(projectId, tl, rel, "audio", label, kind, { text, shotId });
    const trackId = freeTrack(tl, "audio", start, pr.dur!, [], null);
    if (trackById(tl, trackId)?.main)
      throw new Error("Internal error: a sound effect tried to land on the main track.");
    const to = tieTo ? itemById(tl, tieTo) : null;
    if (tieTo && !to) throw new HttpError(409, `Can't tie to "${tieTo}": call get_edit to see the current cut.`);
    const item: EditItem = {
      id: newId(tl),
      track: trackId,
      type: "audio",
      file: rel,
      name: label,
      shotId,
      start,
      in: 0,
      out: r3(pr.dur!),
      speed: 1,
      volume: DEFAULT_VOLUME[kind],
      fadeIn: 0,
      fadeOut: 0,
      opacity: 1,
      scale: 1,
      x: 0,
      y: 0,
      srcDur: pr.dur,
      hasAudio: true,
      role: kind,
      status: "draft",
      prompt: text,
      ...(claudeDraft ? { claudeDraft: true } : {}),
      ...(to ? { tie: { to: to.id, offset: r3(start - to.start) } } : {}),
    };
    tl.items.push(item);
    return { result: item, label: `${label} placed ${clipLabel(tl, item)}` };
  });

  await mutate(
    projectId,
    (q: Film) => {
      recordGeneration(q, {
        kind,
        itemId: it.id,
        mode: "new",
        prompt: text,
        provider: "elevenlabs",
        model: "eleven_text_to_sound_v3",
        params: genParams,
        refs: [],
        cost: 0,
        note: `${kind} (${text.length} chars)`,
        started,
        output: { file: rel, buffer },
        requestId,
      });
    },
    { touch: false },
  ).catch(() => {});

  return {
    item: itemById(t, it.id),
    position: clipLabel(t, it),
    rev: t.rev,
    usage: await eleven.usage().catch(() => null),
  };
}

// ---------- foley (a video-conditioned base layer, one call per clip) ----------
// A sanity ceiling on the clip's own full source at its own speed (well past any real clip at any real speed) -
// not a provider limit (Mirelo itself takes up to 600s). MMAudio's own 30s generation cap is checked separately,
// per model, since it's real and much tighter.
const FOLEY_MAX_SOURCE_SECONDS = 120;
// Mirelo refuses a video under 1s outright; a little margin over that line.
const FOLEY_MIN_SOURCE_SECONDS = 1.05;

// The clip's own full source, at its own speed, with no audio - never just its kept [in, out) range (a deliberate
// call, not a guess): the model sees the whole action for better material/continuity cues, and a short trim
// never starves it of context or falls under its minimum length on its own. Held on its last frame
// (sentSeconds > fullSeconds) when the sped-up source is itself still under the provider's minimum. Returns a
// path under the film's own checks dir; the caller deletes it once it's uploaded.
function renderFoleySource(projectId: string, clip: EditItem, speed: number, fullSeconds: number, sentSeconds: number) {
  if (!hasFfmpeg()) throw new HttpError(409, "A foley pass needs ffmpeg. Install it with: brew install ffmpeg");
  const abs = assetPath(projectId, clip.file as string);
  if (!fs.existsSync(abs)) throw new HttpError(404, "This clip's source file is missing.");
  const out = path.join(checksDir(projectId), `foleysrc_${checkStamp()}.mp4`);
  const vf = [`setpts=(PTS-STARTPTS)/${speed}`];
  if (sentSeconds > fullSeconds) vf.push(`tpad=stop_mode=clone:stop_duration=${r3(sentSeconds - fullSeconds)}`);
  const r = spawnSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-i",
    abs,
    "-vf",
    vf.join(","),
    "-an",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    out,
  ]);
  if (r.status !== 0)
    throw new HttpError(
      502,
      `Couldn't prepare this clip for the foley pass: ${(r.stderr || "").toString().slice(0, 300)}`,
    );
  return out;
}

export interface FoleyRequest {
  materialHint?: string;
  numSamples?: number; // 1-4, default 1
  model?: "mirelo" | "mmaudio"; // default "mirelo"
  claudeDraft?: boolean;
}

export async function addFoley(projectId: string, clipId: string, req: FoleyRequest) {
  const model: "mirelo" | "mmaudio" = req.model === "mmaudio" ? "mmaudio" : "mirelo";
  const numSamples = Math.max(1, Math.min(4, Math.round(req.numSamples ?? 1)));
  if (!fal.ready()) throw new HttpError(409, "No fal key. Add FAL_KEY to the .env file, then restart the server.");
  const t0 = await loadTimeline(projectId);
  const clip = itemById(t0, clipId);
  if (!clip || !isMain(t0, clip))
    throw new HttpError(
      409,
      `"${clipId}" isn't a clip on the main track right now. Call get_edit to see the current cut.`,
    );
  if (!clip.file) throw new HttpError(400, "This clip has no source file to send.");

  const srcDur = clip.srcDur ?? probe(assetPath(projectId, clip.file)).dur;
  if (!srcDur) throw new HttpError(502, "Couldn't read this clip's source length.");
  const speed = clip.speed || 1;
  const fullSeconds = r3(srcDur / speed);
  if (fullSeconds > FOLEY_MAX_SOURCE_SECONDS)
    throw new HttpError(
      400,
      `This clip's full source at ${speed}x is ${fullSeconds}s, over the ${FOLEY_MAX_SOURCE_SECONDS}s a foley pass can send.`,
    );
  const sentSeconds = Math.max(fullSeconds, FOLEY_MIN_SOURCE_SECONDS);
  if (model === "mmaudio" && sentSeconds > 30)
    throw new HttpError(
      400,
      `This clip's full source is ${sentSeconds}s, over MMAudio's 30s cap. Use model: "mirelo" instead, which has none this tight.`,
    );

  const p = await loadProject(projectId);
  const cfg = FOLEY[model];
  const billedSamples = model === "mirelo" ? numSamples : 1;
  const estimatedCost = r3(cfg.price * sentSeconds * billedSamples);
  assertBudget(p, estimatedCost, "a video-conditioned foley pass");

  const sourceFile = renderFoleySource(projectId, clip, speed, fullSeconds, sentSeconds);
  const started = Date.now();
  const genParams = {
    model: cfg.id,
    materialHint: req.materialHint || null,
    numSamples,
    sentSeconds,
    estimatedCost,
  };
  let result: fal.FoleyResult;
  try {
    result = await fal.videoToAudio({
      video: { buffer: fs.readFileSync(sourceFile), mime: "video/mp4" },
      model,
      textPrompt: req.materialHint,
      numSamples,
      durationSeconds: sentSeconds,
      projectId,
      purpose: "video-conditioned foley",
    });
  } catch (e) {
    await mutate(
      projectId,
      (q: Film) => {
        recordFailedGeneration(q, {
          kind: "foley",
          itemId: "draft",
          mode: "new",
          prompt: req.materialHint || "",
          provider: "fal",
          model: cfg.id,
          params: genParams,
          started,
          error: errorText(e),
          requestId: e instanceof ProviderError ? e.requestId : null,
        });
      },
      { touch: false },
    ).catch(() => {});
    throw e;
  } finally {
    fs.rmSync(sourceFile, { force: true });
  }

  // Every sample is time-aligned to the FULL source sent above, not the clip's own kept range - sliced down to
  // exactly [in, out) in that same (sped-up) time axis before placing it, so the placed item ends up the same
  // length as the clip it's tied to, the same shape every other tied sound already has. keptStart/keptEnd are
  // offsets inside the rendered source video, not timeline-absolute time.
  const keptStart = r3(clip.in / speed),
    keptEnd = r3(clip.out / speed);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-foley-"));
  const placed: { item: EditItem; position: string }[] = [];
  let t = t0;
  try {
    for (let i = 0; i < result.samples.length; i++) {
      const sample = result.samples[i];
      const rawFile = path.join(tmpDir, `raw-${i}.${sample.mime.includes("wav") ? "wav" : "mp3"}`);
      const slicedFile = path.join(tmpDir, `sliced-${i}.mp3`);
      fs.writeFileSync(rawFile, sample.buffer);
      if (!trimAudioFile(rawFile, keptStart, keptEnd, slicedFile))
        throw new HttpError(502, "Couldn't cut this foley take down to the clip's own kept range.");
      const buffer = capPeak(fs.readFileSync(slicedFile), "mp3");
      const multi = result.samples.length > 1;
      const label = `Foley: ${req.materialHint || "take"}${multi ? ` (${i + 1}/${result.samples.length})` : ""}`;
      const rel = await saveAsset(projectId, "edit", `foley_${slug(req.materialHint || "take", 24)}_${i + 1}`, {
        buffer,
        mime: "audio/mpeg",
      });
      const pr = probe(assetPath(projectId, rel));
      if (pr.dur == null)
        throw new HttpError(502, "Couldn't read a foley take's length; the file may be corrupt. Nothing was placed.");
      const { t: tt, result: it } = await saveEditChange(projectId, req.claudeDraft ? "claude" : "human", tl => {
        addMedia(projectId, tl, rel, "audio", label, "foley", { shotId: clip.shotId ?? null });
        const trackId = freeTrack(tl, "audio", clip.start, pr.dur!, [], null);
        if (trackById(tl, trackId)?.main)
          throw new Error("Internal error: a foley take tried to land on the main track.");
        const item: EditItem = {
          id: newId(tl),
          track: trackId,
          type: "audio",
          file: rel,
          name: label,
          shotId: clip.shotId ?? null,
          start: clip.start,
          in: 0,
          out: r3(pr.dur!),
          speed: 1,
          volume: DEFAULT_VOLUME.foley,
          fadeIn: 0,
          fadeOut: 0,
          opacity: 1,
          scale: 1,
          x: 0,
          y: 0,
          srcDur: pr.dur,
          hasAudio: true,
          // Every sample starts muted; a person auditions them and unmutes the one they like with the mute checkbox
          // the Inspector's sound panel already has per item - no new picker needed.
          muted: true,
          role: "foley",
          status: "draft",
          prompt: req.materialHint || "",
          ...(req.claudeDraft ? { claudeDraft: true } : {}),
          tie: { to: clip.id, offset: 0 },
        };
        tl.items.push(item);
        return { result: item, label: `${label} placed ${clipLabel(tl, item)}` };
      });
      t = tt;
      placed.push({ item: it, position: clipLabel(tt, it) });

      await mutate(
        projectId,
        (q: Film) => {
          recordGeneration(q, {
            kind: "foley",
            itemId: it.id,
            mode: "new",
            prompt: req.materialHint || "",
            provider: "fal",
            model: cfg.id,
            params: genParams,
            refs: [],
            // The real spend happened once, for every sample this call returned - recorded against the first
            // item only, so addSpend (called once per recordGeneration) never charges the same call twice.
            cost: i === 0 ? estimatedCost : 0,
            note: `foley (${model}, ${result.samples.length} sample${multi ? "s" : ""})`,
            started,
            output: { file: rel, buffer },
            requestId: null,
          });
        },
        { touch: false },
      ).catch(() => {});
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    items: placed.map(x => x.item),
    positions: placed.map(x => x.position),
    rev: t.rev,
    cost: estimatedCost,
  };
}

// ---------- render ----------
interface RenderJob {
  status: string;
  progress: number;
  message: string;
  startedAt: number;
  endedAt?: number;
  file?: string;
  seconds?: number;
}
const renders = new Map<string, RenderJob>();
// Captions, auto-generated from a voiceover (or any audio) already in the film's library: word-level timing from
// ElevenLabs' Scribe (eleven.transcribe), for the page to build one caption text item from, with its words and a
// style. Never places anything itself - saveTimeline does that, the same path any other caption goes through.
export async function transcribeCaptions(projectId: string, { file }: { file: string }) {
  if (!eleven.ready()) throw new HttpError(409, eleven.NO_KEY);
  await ensureFilmLocal(projectId, [file]);
  const abs = assetPath(projectId, file);
  if (!fs.existsSync(abs)) throw new HttpError(404, `"${file}" points at a file this film doesn't have.`);
  const buffer = fs.readFileSync(abs);
  const words = await eleven.transcribe(projectId, {
    buffer,
    mime: mimeFor(file),
    durationSeconds: probe(abs).dur || 3,
  });
  return { words };
}

export const renderStatus = (projectId: string) => renders.get(projectId) || null;

// texts: [{ id, frames: [{ image, dur }] }] PNGs the page drew for each text item (full frame, transparent), one
// per caption segment (shared/edit.ts captionSegments) so a word-by-word highlight animates in the render exactly
// as the preview draws it, without depending on ffmpeg's font support. A plain text item sends exactly one frame.
export interface TextRenderInput {
  id: string;
  frames: { image: string; dur: number }[];
}
export async function startRender(projectId: string, { texts = [] }: { texts?: TextRenderInput[] } = {}) {
  if (!hasFfmpeg()) throw new HttpError(409, "Rendering needs ffmpeg. Install it with: brew install ffmpeg");
  const cur = renders.get(projectId);
  if (cur && cur.status === "running") throw new HttpError(409, "It's already rendering.");
  const t = await loadTimeline(projectId),
    total = duration(t);
  if (!t.items.some(i => PICTURE_TYPES.has(i.type)) || total <= 0)
    throw new HttpError(409, "The timeline is empty. Add some clips first.");
  await ensureFilmLocal(projectId, t.items); // ffmpeg reads each item's file
  const job: RenderJob = { status: "running", progress: 0, message: "Starting", startedAt: Date.now() };
  renders.set(projectId, job);
  render(projectId, t, texts, job)
    .then(r => Object.assign(job, { status: "done", progress: 1, message: "Done", ...r, endedAt: Date.now() }))
    .catch(e => Object.assign(job, { status: "failed", message: e.message, endedAt: Date.now() }));
  return { render: job };
}
const PICTURE_TYPES = new Set(["video", "image", "text"]);

// The ffmpeg command for a timeline. Every picture is laid over a black frame on the output's frame grid, bottom
// track first. A transition is the incoming clip fading in over the old one (cross dissolve), or the old one fading
// to black and the new one in from it (dips), with a white frame faded in and out for a dip to white: the same curves
// the preview draws (transAlpha, whiteAt in shared/edit.ts).
// A camera move (shared/edit.ts camAt): zoompan's window, frame by frame, with the same easing as the preview. The
// picture is upscaled first so the window moves in fractions of an output pixel instead of stepping (4× for stills,
// which sit on screen longest; 2× for clips, to keep the render quick).
export function camFilter(m: CamMove, frames: number, W: number, H: number, still: boolean) {
  const up = still ? 4 : 2,
    p = `(on/${Math.max(1, frames - 1)})`,
    e = m.ease ? `(${p}*${p}*(3-2*${p}))` : p,
    mix = (a: number, b: number) => `(${a}+(${r3(b - a)})*${e})`;
  return [
    `scale=${W * up}:${H * up}`,
    `zoompan=z='${mix(m.from.zoom, m.to.zoom)}':x='(iw-iw/zoom)*(1+${mix(m.from.x, m.to.x)})/2':y='(ih-ih/zoom)*(1+${mix(m.from.y, m.to.y)})/2':d=1:s=${W}x${H}:fps=${FPS}`,
  ];
}

export async function buildRenderArgs(
  projectId: string,
  t: Timeline,
  textFiles: Record<string, string>,
  out: string,
  sizeOverride?: { w: number; h: number },
) {
  const p = await loadProject(projectId),
    { w: W, h: H } = sizeOverride || sizeOf(p),
    total = Math.max(duration(t), 0.1);
  const args = [
    "-y",
    "-f",
    "lavfi",
    "-t",
    String(total),
    "-i",
    `color=c=black:s=${W}x${H}:r=${FPS}`,
    "-f",
    "lavfi",
    "-t",
    String(total),
    "-i",
    "anullsrc=r=48000:cl=stereo",
  ];
  const filters: string[] = [],
    audio: { it: EditItem; idx: number }[] = [];
  let n = 2,
    base = "[0:v]",
    k = 0;
  const main = mainTrack(t),
    mainList = main ? itemsOn(t, main.id) : [];
  // The transition out of a main-track clip is the one on the clip after it.
  const outTrans = (it: EditItem) => {
    const next = mainList[mainList.indexOf(it) + 1];
    return next && next.trans ? next.trans : null;
  };
  // Bottom picture first: the main track, then the tracks above it, nearest first.
  const order = t.tracks
    .filter(x => x.kind !== "audio" && !x.hidden)
    .map((x, i) => [x, i] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([x]) => x);
  for (const tr of order)
    for (const it of t.items.filter(i => i.track === tr.id).sort((a, b) => a.start - b.start)) {
      const L = len(it),
        S = it.start,
        idx = n++;
      if (it.type === "text") {
        // One or more segments (captionSegments, shared/edit.ts), each its own PNG, concatenated with real
        // per-segment durations - a word-by-word highlight, or a plain text item's single unchanging picture.
        const list = textFiles[it.id];
        if (!list) {
          n--;
          continue;
        }
        args.push("-f", "concat", "-safe", "0", "-i", list);
      } else if (it.type === "image")
        args.push(
          "-loop",
          "1",
          "-framerate",
          String(FPS),
          "-t",
          String(L),
          "-i",
          assetPath(projectId, it.file as string),
        );
      else if (it.freeze != null) args.push("-ss", String(it.freeze), "-i", assetPath(projectId, it.file as string));
      else {
        // A derived interpolated file stands in for the original at render time - same
        // in/out points, since RIFE only adds frames between the ones already there, never changes the clip's
        // own real-time length; only the frames `fps` resampling draws from are better.
        const source = it.interpolated && it.interpolated.from === it.file ? it.interpolated.file : (it.file as string);
        args.push("-ss", String(it.in), "-t", String(r3(it.out - it.in)), "-i", assetPath(projectId, source));
      }
      const chain: string[] = [];
      // Each piece is padded with copies of its last frame, then cut to exactly its frames on the output grid, so cuts
      // meet without a black frame.
      const f0 = Math.round(S * FPS),
        f1 = Math.max(f0 + 1, Math.round((S + L) * FPS));
      const pad = "tpad=stop_mode=clone:stop_duration=0.25",
        frames = `trim=end_frame=${f1 - f0}`;
      if (it.freeze != null) chain.push("trim=end_frame=1", "loop=loop=-1:size=1:start=0", `fps=${FPS}`, frames);
      else if (it.type === "video") chain.push(`setpts=(PTS-STARTPTS)/${it.speed || 1}`, `fps=${FPS}`, pad, frames);
      else chain.push(`fps=${FPS}`, pad, frames);
      chain.push("setpts=PTS-STARTPTS");
      if (it.type !== "text") {
        chain.push(`scale=${W}:${H}:force_original_aspect_ratio=increase`, `crop=${W}:${H}`);
        if (it.move) chain.push(...camFilter(it.move, f1 - f0, W, H, it.type === "image"));
        if (Math.abs((it.scale || 1) - 1) > 1e-3) chain.push(`scale=iw*${it.scale}:ih*${it.scale}`);
      }
      chain.push("format=rgba");
      if ((it.opacity ?? 1) < 1) chain.push(`colorchannelmixer=aa=${it.opacity}`);
      if (it.fadeIn > 0) chain.push(`fade=t=in:st=0:d=${it.fadeIn}:alpha=1`);
      if (it.fadeOut > 0) chain.push(`fade=t=out:st=${r3(L - it.fadeOut)}:d=${it.fadeOut}:alpha=1`);
      if (tr.main && it.trans) {
        const d = it.trans.dur;
        chain.push(
          it.trans.type === "dissolve"
            ? `fade=t=in:st=0:d=${d}:alpha=1`
            : `fade=t=in:st=${r3(d / 2)}:d=${r3(d / 2)}:alpha=1`,
        );
      }
      const o = tr.main ? outTrans(it) : null;
      if (o && o.type !== "dissolve") chain.push(`fade=t=out:st=${r3(L - o.dur)}:d=${r3(o.dur / 2)}:alpha=1`);
      chain.push(`setpts=PTS+${f0}/${FPS}/TB`);
      filters.push(`[${idx}:v]${chain.join(",")}[p${k}]`);
      const x = it.type === "text" ? "0" : `(W-w)/2+${r3((it.x || 0) * W)}`,
        y = it.type === "text" ? "0" : `(H-h)/2+${r3((it.y || 0) * H)}`;
      filters.push(
        `${base}[p${k}]overlay=x=${x}:y=${y}:eof_action=pass:enable='between(t,${r3((f0 - 0.5) / FPS)},${r3((f1 - 0.5) / FPS)})'[b${k}]`,
      );
      base = `[b${k}]`;
      k++;
      if (it.type === "video" && it.hasAudio && it.freeze == null && (it.volume ?? 1) > 0 && !it.muted && !tr.muted)
        audio.push({ it, idx });
    }
  // Dips to white: a white frame that fades in to the cut and out after it.
  for (const it of mainList) {
    if (!it.trans || it.trans.type !== "white") continue;
    const d = it.trans.dur,
      idx = n++;
    args.push("-f", "lavfi", "-t", String(d), "-i", `color=c=white:s=${W}x${H}:r=${FPS}`);
    filters.push(
      `[${idx}:v]format=rgba,fade=t=in:st=0:d=${r3(d / 2)}:alpha=1,fade=t=out:st=${r3(d / 2)}:d=${r3(d / 2)}:alpha=1,setpts=PTS+${r3(it.start)}/TB[w${k}]`,
    );
    filters.push(
      `${base}[w${k}]overlay=eof_action=pass:enable='between(t,${r3(it.start)},${r3(it.start + d)})'[b${k}]`,
    );
    base = `[b${k}]`;
    k++;
  }
  const silent = new Set(t.tracks.filter(x => x.muted || x.hidden).map(x => x.id));
  for (const it of t.items.filter(i => i.type === "audio" && !silent.has(i.track))) {
    if ((it.volume ?? 1) <= 0 || it.muted) continue;
    const idx = n++;
    args.push("-ss", String(it.in), "-t", String(r3(it.out - it.in)), "-i", assetPath(projectId, it.file as string));
    audio.push({ it, idx });
  }
  const mixes = ["[1:a]"];
  const voiceLabels: string[] = [];
  const duckedEntries: { label: string; j: number; role: "music" | "room" }[] = [];
  audio.forEach(({ it, idx }, j) => {
    const L = len(it),
      chain = ["asetpts=PTS-STARTPTS", ...atempo(it.speed || 1), `atrim=duration=${L}`, `volume=${it.volume ?? 1}`];
    if (it.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${it.fadeIn}`);
    if (it.fadeOut > 0) chain.push(`afade=t=out:st=${r3(L - it.fadeOut)}:d=${it.fadeOut}`);
    const ms = Math.round(it.start * 1000);
    chain.push(`adelay=${ms}|${ms}`, "aformat=sample_rates=48000:channel_layouts=stereo");
    filters.push(`[${idx}:a]${chain.join(",")}[s${j}]`);
    if (it.type === "audio" && it.role === "voice") voiceLabels.push(`[s${j}]`);
    else if (it.type === "audio" && (it.role === "music" || it.role === "room"))
      duckedEntries.push({ label: `[s${j}]`, j, role: it.role });
    else mixes.push(`[s${j}]`);
  });
  // Music ducks under voice by default: a real sidechain compressor driven by where voice
  // is actually present, not a guessed overlap window with manual gain automation. A room bed ducks too,
  // more lightly: it's the one generated-sound role that's a continuous background texture playing under
  // every line in a scene by design (playbook: "the room always present"), the same reason music already ducks -
  // not an event Claude placed at a specific moment, which effect and foley both are. Ducking those would fight a
  // deliberate placement instead of helping it, so they're never in duckedEntries. Room's own params are gentler
  // (lower ratio, higher threshold, slower attack/release) so it stays subtly present rather than disappearing
  // under a line the way music does.
  const DUCK_PARAMS: Record<"music" | "room", string> = {
    music: "threshold=0.05:ratio=8:attack=5:release=300",
    room: "threshold=0.08:ratio=3:attack=15:release=400",
  };
  if (voiceLabels.length && duckedEntries.length) {
    // Every label consumed by more than one downstream filter is split with asplit, never just referenced
    // twice: reused as-is, a label like this can break ffmpeg's own filtergraph parser once a video chain is
    // also present in the same graph (reproduced directly against a real build; not a logic error here) - each
    // voice line feeds both the sidechain reference and the final mix, so each needs its own real split.
    // sidechaincompress has its own EOF handling, unlike amix: a sidechain (or main) input that reaches the end
    // of its own real audio early - a short voice line, a music bed shorter than the whole render - can cut the
    // compressor's own output short right there instead of coasting on like amix's duration=first already
    // promises everywhere else. Padded to the render's own total length so niether input runs out first.
    const voiceForSidechain: string[] = [];
    voiceLabels.forEach((label, i) => {
      const raw = `[vscraw${i}]`,
        padded = `[vsc${i}]`,
        forFinalMix = `[vmix${i}]`;
      filters.push(`${label}asplit=2${raw}${forFinalMix}`);
      filters.push(`${raw}apad=whole_dur=${total}${padded}`);
      voiceForSidechain.push(padded);
      mixes.push(forFinalMix);
    });
    let sidechainLabel = voiceForSidechain[0];
    if (voiceForSidechain.length > 1) {
      filters.push(
        `${voiceForSidechain.join("")}amix=inputs=${voiceForSidechain.length}:duration=longest:normalize=0[voicemix]`,
      );
      sidechainLabel = "[voicemix]";
    }
    let sidechainRefs = [sidechainLabel];
    if (duckedEntries.length > 1) {
      sidechainRefs = duckedEntries.map((_, i) => `[scref${i}]`);
      filters.push(`${sidechainLabel}asplit=${duckedEntries.length}${sidechainRefs.join("")}`);
    }
    duckedEntries.forEach(({ label, j, role }, i) => {
      const padded = `[mpad${j}]`;
      filters.push(`${label}apad=whole_dur=${total}${padded}`);
      filters.push(`${padded}${sidechainRefs[i]}sidechaincompress=${DUCK_PARAMS[role]}[sduck${j}]`);
    });
    for (const { j } of duckedEntries) mixes.push(`[sduck${j}]`);
  } else {
    for (const { label } of duckedEntries) mixes.push(label);
    mixes.push(...voiceLabels);
  }
  filters.push(`${mixes.join("")}amix=inputs=${mixes.length}:duration=first:normalize=0[aout0]`);
  // Normalized mix: -14 LUFS integrated, peaks held to -1 dBTP. Single-pass loudnorm - a real
  // two-pass measure-then-correct would need a separate ffmpeg pass this render pipeline doesn't run yet; noted
  // in the feature doc as a precision upgrade, not silently skipped. Only over a real stretch: loudnorm's own
  // loudness measurement needs more than a couple of seconds to work with, and render_frame/render_frames/
  // render_clip can ask for windows far shorter than that - skip it there rather than fail the whole render.
  const LOUDNORM_MIN_SECONDS = 3;
  filters.push(total >= LOUDNORM_MIN_SECONDS ? `[aout0]loudnorm=I=-14:TP=-1:LRA=11[aout]` : "[aout0]anull[aout]");
  filters.push(`${base}format=yuv420p[vout]`);
  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    "-t",
    String(total),
    "-r",
    String(FPS),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    out,
  );
  return { args: capThreads(args), total };
}

// One decoding thread per input and one per filter, with the filter graph on a few threads. Left to itself
// ffmpeg gives every input and every scaler a thread per core, and a long timeline (Untitled Film 2: 78 shots, 106
// inputs) runs the Mac out of threads: the scalers fail to start and the encoder gets nothing ("Invalid argument").
const GRAPH_THREADS = 4;
export function capThreads(args: string[]): string[] {
  return [
    "-filter_threads",
    "1",
    "-filter_complex_threads",
    String(GRAPH_THREADS),
    ...args.flatMap(x => (x === "-i" ? ["-threads", "1", x] : [x])),
  ];
}

// atempo takes 0.5..2 per step, so bigger changes are chained.
function atempo(speed: number) {
  const out: string[] = [];
  let s = speed;
  while (s > 2) {
    out.push("atempo=2");
    s /= 2;
  }
  while (s < 0.5) {
    out.push("atempo=0.5");
    s /= 0.5;
  }
  if (Math.abs(s - 1) > 1e-3) out.push(`atempo=${r3(s)}`);
  return out;
}

// Writes each text item's segments as PNGs plus an ffmpeg concat list naming them with their real durations, so a
// single-frame plain text item renders exactly as it always did, and a multi-segment caption's word-by-word
// highlight plays back frame-accurate without needing one PNG per output frame. The concat demuxer only honors a
// `duration` line once another `file` line follows it, so the last file is listed twice (its own, well-documented
// workaround) to make its duration actually count.
function writeTextList(tmp: string, id: string, frames: { image: string; dur: number }[]): string | null {
  const files: string[] = [];
  for (let i = 0; i < frames.length; i++) {
    const m = parseDataUrl(frames[i].image);
    if (!m) return null;
    const f = path.join(tmp, `text_${id}_${i}.png`);
    fs.writeFileSync(f, m.buffer);
    files.push(f);
  }
  const lines = files.flatMap((f, i) => [`file '${f}'`, `duration ${Math.max(frames[i].dur, MIN_SEG).toFixed(6)}`]);
  lines.push(`file '${files[files.length - 1]}'`);
  const list = path.join(tmp, `text_${id}.txt`);
  fs.writeFileSync(list, lines.join("\n") + "\n");
  return list;
}
const MIN_SEG = 1 / FPS;

async function render(projectId: string, t: Timeline, texts: TextRenderInput[], job: RenderJob) {
  const p = await loadProject(projectId);
  const dir = ensureDir(path.join(projectDir(projectId), "exports"));
  const tmp = ensureDir(path.join(dir, ".render"));
  const textFiles: Record<string, string> = {};
  for (const x of texts || []) {
    if (!/^[\w-]+$/.test(String(x.id))) continue;
    const list = writeTextList(tmp, x.id, x.frames || []);
    if (list) textFiles[x.id] = list;
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 15);
  const out = path.join(dir, `${slug(p.title)}_edit_${stamp}.mp4`);
  const { args, total } = await buildRenderArgs(projectId, t, textFiles, out);
  job.message = "Rendering";
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", ["-loglevel", "error", "-progress", "pipe:1", "-nostats", ...args]);
    let err = "";
    proc.stdout.on("data", d => {
      const m = /out_time_(?:ms|us)=(\d+)/.exec(String(d).split("\n").reverse().join("\n"));
      if (m) job.progress = Math.min(0.99, Number(m[1]) / 1e6 / total);
    });
    proc.stderr.on("data", d => (err += d));
    proc.on("error", reject);
    proc.on("close", code =>
      code === 0
        ? resolve()
        : reject(new Error(`The render failed: ${err.trim().split("\n").slice(-3).join(" ").slice(0, 400)}`)),
    );
  });
  fs.rmSync(tmp, { recursive: true, force: true }); // the text pictures and concat lists were only for this render
  await recordClipOutcomes(p, t).catch(e => console.error("kept/cut record failed:", e)); // a record only; never blocks the render
  job.message = "Saving";
  await adoptFinal(projectId, out, path.basename(out));
  return { file: path.relative(projectDir(projectId), out), seconds: total };
}

// Kept or cut: at render time, say whether each clip that was ever generated actually survived into this
// export, or was made and never used. Read straight from the timeline that was just rendered — the same tracks and
// trim points buildRenderArgs used — never guessed from approval status. A record only; nothing here suggests a cut.
async function recordClipOutcomes(p: Film, t: Timeline) {
  const rendered = new Set(t.tracks.filter(tr => tr.kind !== "audio" && !tr.hidden).map(tr => tr.id));
  const usedSeconds = new Map<string, number>(); // output file -> seconds actually used in this export
  for (const it of t.items) {
    if (!it.file || !rendered.has(it.track)) continue;
    const L = len(it);
    if (L > 0) usedSeconds.set(it.file, (usedSeconds.get(it.file) || 0) + L);
  }
  const generations = await listGenerations(p.id);
  for (const g of generations) {
    if (g.kind !== "clip" || g.error || !g.output_file) continue;
    const used = usedSeconds.get(g.output_file as string) || 0;
    await insertOutcome({
      film: p.id,
      itemKind: "clip",
      itemId: String(g.item_id),
      file: g.output_file as string,
      kind: used > 0 ? "kept" : "cut",
      note: used > 0 ? `${r3(used)}s used in the final cut` : "not in the final cut",
      mock: !!g.mock,
    });
  }
}

// ---------- Claude's render checks (a way to actually look at the cut before touching it) ----------
// render_frame and render_frames let Claude view the composited cut as images (it can't watch video); render_clip
// makes a short file a person can open to check motion for real. All three go through the same buildRenderArgs every
// export uses, windowed to just the stretch asked for (shared/edit.ts windowTimeline) — never a second render path
// to keep in sync, never a Final, never part of an export. Saved at assets/edit/.checks/, dot-prefixed so
// adoptLooseFiles never mistakes one for new media, and swept on a schedule like other scratch files
// (checks-trim.ts) rather than kept.
const CHECKS_DIR = "edit/.checks";
const CHECK_SIZE = { w: 480, h: 270 }; // quick to render; plenty to read a mouth or a trim point by eye
const MAX_CHECK_FRAMES = 60;
const MAX_CHECK_CLIP_SECONDS = 20;

function checksDir(projectId: string) {
  return ensureDir(assetPath(projectId, CHECKS_DIR));
}
const checkStamp = () => `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

// Renders [from, to) of the current cut to `out`, at `size` (defaults to the film's own resolution). The one
// piece of real work all three render checks share.
async function renderWindow(projectId: string, from: number, to: number, out: string, size = CHECK_SIZE) {
  if (!hasFfmpeg()) throw new HttpError(409, "A render check needs ffmpeg. Install it with: brew install ffmpeg");
  if (!(to > from)) throw new HttpError(400, "`to` must be after `from`.");
  const t = await loadTimeline(projectId);
  const total = duration(t);
  const w = windowTimeline(t, Math.max(0, from), Math.min(total, to));
  if (!w.items.length)
    throw new HttpError(400, `Nothing in the cut between ${from}s and ${to}s (it runs to ${total}s).`);
  await ensureFilmLocal(projectId, w.items);
  const { args } = await buildRenderArgs(projectId, w, {}, out, size); // {}: these checks never render captions
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", ["-loglevel", "error", ...args]);
    let err = "";
    proc.stderr.on("data", d => (err += d));
    proc.on("error", reject);
    proc.on("close", code =>
      code === 0
        ? resolve()
        : reject(new Error(`The check render failed: ${err.trim().split("\n").slice(-3).join(" ").slice(0, 400)}`)),
    );
  });
}

// One still of the cut at `at`, as image content — nothing is left on disk.
export async function renderFrame(projectId: string, at: number) {
  const dir = checksDir(projectId),
    stamp = checkStamp(),
    mp4 = path.join(dir, `frame_${stamp}.mp4`),
    jpg = path.join(dir, `frame_${stamp}.jpg`);
  try {
    await renderWindow(projectId, at, at + 2 / FPS, mp4);
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", mp4, "-frames:v", "1", "-q:v", "3", jpg]);
    if (r.status !== 0) throw new Error(`Couldn't read the frame back: ${(r.stderr || "").toString().slice(0, 400)}`);
    return { image: fs.readFileSync(jpg), at };
  } finally {
    fs.rmSync(mp4, { force: true });
    fs.rmSync(jpg, { force: true });
  }
}

// A contact sheet of frames sampled across [from, to) at `fps`, each tile labelled with its real timeline time —
// how Claude finds where a mouth actually moves, or checks a trim lines up, without being able to watch video.
// Capped so a careless range can't ask for an enormous render.
// Exact contact frames need more than 12fps over a short span (spotting where a hand
// actually meets an object). A longer range keeps the original cap - this is for a short, close look, not a
// cheaper way to sample a whole clip at high rate.
const SHORT_WINDOW_SECONDS = 2.5;
const SHORT_WINDOW_MAX_FPS = 24;
const LONG_WINDOW_MAX_FPS = 12;
// A closer look: render_frames' tiles are sized from a fixed 240px long side (contactsheet.ts),
// which comes out ~136px wide for a 9:16 film - plenty to check a trim point, not enough to read a mouth or a
// hand's contact with something. zoom crops the rendered window (fractions of CHECK_SIZE, 0-1) before tiling,
// so the same tile budget goes entirely on the region that matters instead of the whole frame.
export interface FrameZoom {
  x: number;
  y: number;
  w: number;
  h: number;
}
export async function renderFrames(projectId: string, from: number, to: number, fpsIn: number, zoom?: FrameZoom) {
  const maxFps = to - from <= SHORT_WINDOW_SECONDS ? SHORT_WINDOW_MAX_FPS : LONG_WINDOW_MAX_FPS;
  const fps = Math.max(1, Math.min(maxFps, Math.round(fpsIn || 4)));
  const count = Math.round((to - from) * fps);
  if (count < 1) throw new HttpError(400, "That range has nothing to sample at this fps.");
  if (count > MAX_CHECK_FRAMES)
    throw new HttpError(
      400,
      `That's ${count} frames at ${fps}fps, over the ${MAX_CHECK_FRAMES}-frame limit. Narrow the range or lower fps.`,
    );
  const dir = checksDir(projectId),
    stamp = checkStamp(),
    mp4 = path.join(dir, `frames_${stamp}.mp4`),
    pattern = path.join(dir, `frames_${stamp}_%03d.jpg`);
  let files: string[] = [];
  try {
    await renderWindow(projectId, from, to, mp4);
    // Crop pixels, clamped inside CHECK_SIZE's own canvas - a zoom rectangle that strays off the frame is pulled
    // back in rather than refused, since the exact edges of what Claude can see aren't worth a round trip over.
    const sz = sizeOf(await loadProject(projectId));
    let crop: { x: number; y: number; w: number; h: number } | null = null,
      aspect = sz.w / sz.h;
    if (zoom) {
      const cw = Math.max(8, Math.min(CHECK_SIZE.w, Math.round(zoom.w * CHECK_SIZE.w))),
        ch = Math.max(8, Math.min(CHECK_SIZE.h, Math.round(zoom.h * CHECK_SIZE.h)));
      const cx = Math.max(0, Math.min(CHECK_SIZE.w - cw, Math.round(zoom.x * CHECK_SIZE.w))),
        cy = Math.max(0, Math.min(CHECK_SIZE.h - ch, Math.round(zoom.y * CHECK_SIZE.h)));
      crop = { x: cx, y: cy, w: cw, h: ch };
      aspect = cw / ch;
    }
    const vf = crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},fps=${fps}` : `fps=${fps}`;
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", mp4, "-vf", vf, "-q:v", "4", pattern]);
    if (r.status !== 0) throw new Error(`Couldn't sample frames: ${(r.stderr || "").toString().slice(0, 400)}`);
    files = fs
      .readdirSync(dir)
      .filter(n => n.startsWith(`frames_${stamp}_`))
      .sort();
    if (!files.length) throw new Error("No frames came out of that range.");
    // No unit suffix: the contact sheet's tiny built-in font has no "s" glyph, and the reply's own text says
    // these are seconds.
    const tiles: SheetTile[] = files.map((name, i) => ({
      label: `${r3(from + i / fps)}`,
      file: path.join(dir, name),
    }));
    const image = await contactSheet(tiles, aspect, crop ? ZOOM_LONG_SIDE : undefined);
    return { image, from, to, fps, frames: tiles.length, zoomed: !!crop };
  } finally {
    fs.rmSync(mp4, { force: true });
    for (const name of files) fs.rmSync(path.join(dir, name), { force: true });
  }
}
// A zoomed tile is already a crop of the subject, so it earns a bigger tile too - not just the same 240px
// budget looking at a smaller area. Still modest: a handful of tiles at this size stays well under any
// reasonable image-reply budget.
const ZOOM_LONG_SIDE = 360;

// A short, low-res file of [from, to) for a person to actually watch, kept on disk (unlike the two above) until the
// scheduled sweep clears it — Claude only ever reports where it is, never embeds it (it can't view video anyway).
export async function renderClip(projectId: string, from: number, to: number) {
  if (to - from > MAX_CHECK_CLIP_SECONDS)
    throw new HttpError(
      400,
      `Keep a check clip to ${MAX_CHECK_CLIP_SECONDS}s or less to stay quick; ${r3(to - from)}s is too long.`,
    );
  checksDir(projectId); // ensures the directory exists
  const rel = `${CHECKS_DIR}/clip_${checkStamp()}.mp4`;
  await renderWindow(projectId, from, to, assetPath(projectId, rel));
  return { file: rel, url: assetUrl(projectId, rel), from, to, seconds: r3(to - from) };
}

// ---------- check_sound (as close as Claude gets to hearing its own mix) ----------
// One image: a row of frame thumbnails over a waveform of the real mix, both spanning the same range and width,
// so "loud here but nothing on screen" or "silence under a visible contact" is visible directly - Claude can't
// view video, let alone listen, so this is the closest substitute for actually hearing the sound pass's own
// work. Plus a numeric level per audio item overlapping the range, read straight off that item's own source
// file (never pulled back out of the mixed render, which isn't possible once things are mixed), so "this one's
// far too loud" is a number next to dialogue's number, not a guess.
const CHECK_SOUND_MAX_SECONDS = 20; // same ballpark as render_clip's own cap
const THUMB_W = 160,
  THUMB_H = 90; // CHECK_SIZE's own 16:9 shape, scaled down
export const WAVE_HEIGHT = 90,
  WAVE_BG_HEX = "0xd9d9d9", // light grey, fully opaque - showwavespic's own background is transparent, invisible on light
  WAVE_BG = [0xd9, 0xd9, 0xd9] as const, // WAVE_BG_HEX as RGB, for tests to check contrast against
  WAVE_LINE = "0x202020"; // dark, for contrast against WAVE_BG
export async function checkSound(projectId: string, from: number, to: number) {
  if (!hasFfmpeg()) throw new HttpError(409, "check_sound needs ffmpeg. Install it with: brew install ffmpeg");
  if (!(to > from)) throw new HttpError(400, "`to` must be after `from`.");
  if (to - from > CHECK_SOUND_MAX_SECONDS)
    throw new HttpError(
      400,
      `Keep a sound check to ${CHECK_SOUND_MAX_SECONDS}s or less; ${r3(to - from)}s is too long.`,
    );
  const t = await loadTimeline(projectId);
  const total = duration(t);
  const w = windowTimeline(t, Math.max(0, from), Math.min(total, to));
  if (!w.items.length)
    throw new HttpError(400, `Nothing in the cut between ${from}s and ${to}s (it runs to ${total}s).`);
  await ensureFilmLocal(projectId, w.items);

  const dir = checksDir(projectId),
    stamp = checkStamp(),
    mp4 = path.join(dir, `sound_${stamp}.mp4`),
    png = path.join(dir, `sound_${stamp}.png`);
  try {
    await renderWindow(projectId, from, to, mp4);
    const n = Math.max(4, Math.min(10, Math.round(to - from) || 1));
    const waveW = n * THUMB_W;
    const graph =
      `[0:v]fps=${r3(n / (to - from))},scale=${THUMB_W}:${THUMB_H},tile=${n}x1[thumbs];` +
      // showwavespic's own background is transparent and its default line color is white - invisible against
      // almost any real background (checked directly: drawn pixels came back alpha 0). Composited here onto an
      // opaque, light background with a dark line instead.
      `color=c=${WAVE_BG_HEX}:s=${waveW}x${WAVE_HEIGHT}:d=1[wavebg];` +
      // scale=sqrt, not the default lin (a quiet bed, around -52dB, is a sliver of a pixel - invisible even
      // though it's really there) or log (which saturates: a -52dB bed and a -6dB spike both read as nearly
      // full height). sqrt keeps a quiet bed visible as a thin line while a louder take still stands out
      // clearly taller - checked directly: -52dB draws 1px tall, -6dB draws 18px tall, at this same height.
      `[0:a]aformat=channel_layouts=mono,showwavespic=s=${waveW}x${WAVE_HEIGHT}:colors=${WAVE_LINE}:scale=sqrt[wave];` +
      `[wavebg][wave]overlay=format=rgb[waveflat];` +
      `[thumbs][waveflat]vstack=inputs=2[out]`;
    const r = spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      mp4,
      "-filter_complex",
      graph,
      "-map",
      "[out]",
      "-frames:v",
      "1",
      png,
    ]);
    if (r.status !== 0)
      throw new Error(`Couldn't build the sound check image: ${(r.stderr || "").toString().slice(0, 400)}`);

    const levels = w.items
      .filter(it => it.type === "audio")
      .map(it => {
        const abs = assetPath(projectId, it.file as string);
        const lv = fs.existsSync(abs) ? levelOf(abs, it.in, it.out, it.volume ?? 1) : null;
        return {
          id: it.id,
          role: it.role ?? null,
          tie: it.tie ?? null,
          volume: it.volume ?? 1,
          start: r3(from + it.start),
          end: r3(from + end(it)),
          meanDb: lv?.meanDb ?? null,
          peakDb: lv?.peakDb ?? null,
        };
      });
    return { image: fs.readFileSync(png), from, to, levels };
  } finally {
    fs.rmSync(mp4, { force: true });
    fs.rmSync(png, { force: true });
  }
}
