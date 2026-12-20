// The editor's state: the timeline, the library, the selection, the playhead, undo/redo and saving. Every change goes
// through change(): it applies the edit, applies the timeline rules (shared/edit.ts) and saves a moment later. Pages
// read it through useEditor(), which redraws them when anything changes.
// Undo/redo walk the Edit step's own persisted history, not an in-memory stack: Claude's edits land
// there too, labelled, so Undo reaches them exactly like a person's own. A live drag still gets an instant local
// cancel (dragBefore below) without involving any of this.
import { useSyncExternalStore } from "react";
import { get, put, post, BUILD, ApiError } from "../api.js";
import { toast } from "../util.js";
import { clone, duration, normalizeEdit, type EditItem, type Timeline } from "/shared/edit.js";
import type { SoundExtra } from "./contract.js";
import type { CastRow } from "./voicecast.js";

export interface LibItem extends SoundExtra {
  id: string;
  type: "video" | "image" | "audio" | "text";
  file: string;
  name: string;
  dur: number | null;
  hasAudio?: boolean;
  origin?: string;
  shotId?: string | number;
  thumb?: string | null;
  approved?: boolean;
  still?: boolean;
  part?: boolean;
  text?: string;
  voice?: string;
}
export interface Line {
  shotId: string | number;
  n: number;
  speaker: string;
  charId: string | null;
  text: string;
}
export interface Voice {
  id: string;
  name: string;
  about: string;
  preview: string | null;
  owner?: string;
  mine: boolean;
}
export interface RenderJob {
  status: string;
  progress: number;
  message: string;
  file?: string;
}
// This month's ElevenLabs balance (Edit's Audio tab and the Voice tab share this one shape).
export interface Usage {
  used: number;
  limit: number;
}
export type Tab = "media" | "sounds" | "voices" | "text";
// One edit's history row (server/store/films.ts's EditHistoryEntry), without its doc snapshot.
export interface HistoryEntry {
  id: number;
  rev: number;
  by: "human" | "claude";
  label: string;
  at: string;
}
// Set when a poll or a save notices the timeline changed somewhere else since this page last saw it — Claude's
// MCP tools, or another tab. Shown as a banner; resolved explicitly (reload or keep this page's version), never
// silently.
export interface EditConflict {
  message: string;
}

export interface EditorState {
  pid: string | null;
  t: (Timeline & { voices?: Record<string, { id: string; name: string }> }) | null;
  lib: LibItem[];
  lines: Line[];
  models: { id: string; label: string }[];
  model: string;
  voiceReady: boolean;
  usage: Usage | null;
  ffmpeg: boolean;
  sel: Set<string>;
  time: number;
  playing: boolean;
  pps: number; // timeline zoom: pixels per second
  clip: EditItem[] | null; // the editor's clipboard
  render: RenderJob | null;
  tab: Tab;
  loading: boolean;
  error: string | null;
  saveState: "saved" | "saving" | "unsaved";
  history: HistoryEntry[]; // the last few entries (edit_history), newest first — the history panel's list
  conflict: EditConflict | null;
  // True from the moment Reload/Keep mine is clicked until that choice's own fetch/save settles. The poll must
  // not reflag a conflict against the stale rev this page is still holding while that settles, and the banner
  // shows a loading state instead of the buttons, so there's nothing left to double-click.
  resolvingConflict: boolean;
  // Voices: the right panel follows casting and a script line the same way it follows a timeline
  // item, so this lives here rather than as local state the Inspector couldn't otherwise see.
  pickingVoice: CastRow | null; // casting this row opens the picker in the right panel
  pickingLine: { shotId: string | number; idx: number } | null; // this script line's Make/Again is in the right panel
  myVoices: Voice[]; // the account's own saved ElevenLabs voices, fetched once per visit to the tab
  voicePreviews: Record<string, string>; // this session's just-picked voices' preview URLs, keyed by CastRow.key
  voiceModel: string; // defaults to the first model once S.models loads; changed from the Edit bar's ⋯ menu
  voiceStability: number;
  voiceBusy: string | null; // the line key a take is being made for, if any
  addingSound: boolean; // a new sound's empty prompt/kind/Generate is open in the right panel (Sounds tab)
}

export const S: EditorState = {
  pid: null,
  t: null,
  lib: [],
  lines: [],
  models: [],
  model: "",
  voiceReady: false,
  usage: null,
  ffmpeg: true,
  sel: new Set(),
  time: 0,
  playing: false,
  pps: 60,
  clip: null,
  render: null,
  tab: "media",
  loading: false,
  history: [],
  conflict: null,
  resolvingConflict: false,
  error: null,
  saveState: "saved",
  pickingVoice: null,
  pickingLine: null,
  myVoices: [],
  voicePreviews: {},
  voiceModel: "",
  voiceStability: 0.5,
  voiceBusy: null,
  addingSound: false,
};

// ---------- redraws ----------
let version = 0;
const listeners = new Set<() => void>();
export function emit() {
  version++;
  listeners.forEach(f => f());
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};
export function useEditor() {
  useSyncExternalStore(subscribe, () => version);
  return S;
}
// The playhead moves every frame while playing: only the playhead and the clock listen to that.
let timeVersion = 0;
const timeListeners = new Set<() => void>();
export function emitTime() {
  timeVersion++;
  timeListeners.forEach(f => f());
}
const subscribeTime = (f: () => void) => {
  timeListeners.add(f);
  return () => timeListeners.delete(f);
};
export function useTime() {
  useSyncExternalStore(subscribeTime, () => timeVersion);
  return S.time;
}

// Zoom changes many times a second while ⌘-swiping: only the timeline listens to that, not the whole editor.
let zoomVersion = 0;
const zoomListeners = new Set<() => void>();
export function emitZoom() {
  zoomVersion++;
  zoomListeners.forEach(f => f());
}
const subscribeZoom = (f: () => void) => {
  zoomListeners.add(f);
  return () => zoomListeners.delete(f);
};
export function useZoom() {
  useSyncExternalStore(subscribeZoom, () => zoomVersion);
  return S.pps;
}

// ---------- loading ----------
export async function load(pid: string) {
  S.pid = pid;
  S.loading = true;
  S.error = null;
  emit();
  try {
    const r = await get(`/api/projects/${encodeURIComponent(pid)}/edit`);
    S.t = r.timeline;
    S.lib = r.library;
    S.lines = r.lines;
    S.models = r.models;
    S.model = r.model;
    if (!S.voiceModel) S.voiceModel = r.model || r.models[0]?.id || "";
    S.voiceReady = r.voiceReady;
    S.usage = r.usage;
    S.ffmpeg = r.ffmpeg;
    S.render = r.render;
    S.sel.clear();
    S.time = Math.min(S.time, duration(r.timeline));
    S.conflict = null;
    localUndo = null;
    localRedo = null;
    redoTarget = null;
    void pollStatus(); // the history panel's first fill; no need to block the page on it
  } catch (e) {
    S.error = e instanceof Error ? e.message : String(e);
  }
  S.loading = false;
  emit();
}

// ---------- the short poll: notices a write this page hasn't seen ----------
const POLL_MS = 3000;
let pollTimer: ReturnType<typeof setInterval> | null = null;
export function startPoll() {
  stopPoll();
  pollTimer = setInterval(() => void pollStatus(), POLL_MS);
}
export function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}
function conflictMessage(by: "human" | "claude", label: string) {
  return `${by === "claude" ? "Claude" : "You (another tab)"} changed the edit ("${label}"). Reload to see it, or keep what you have.`;
}
// Any write to the Edit document that isn't the debounced timeline save (an upload, a voiceover take, choosing a
// voice): these have real latency of their own (file I/O, probing, a provider call), and `dirty` says nothing
// about them — it's only ever set for the queued timeline save. Without this, the poll can land in the gap
// between the server committing one of these writes and the response reaching this page to sync S.t.rev,
// and flag that gap as a conflict with no one actually having changed anything this page doesn't know about.
let writesInFlight = 0;
export function beginEditWrite() {
  writesInFlight++;
}
export function endEditWrite() {
  writesInFlight = Math.max(0, writesInFlight - 1);
}
async function pollStatus() {
  if (!S.pid || !S.t) return;
  try {
    const r = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/status`);
    S.history = r.history;
    // A live drag, an edit not yet saved, or a write of one of the kinds above still in flight always wins
    // here: the write itself will hit the same conflict, with the same message, once it settles — never
    // interrupt any of them partway through.
    if (
      !S.conflict &&
      !S.resolvingConflict &&
      !dirty &&
      !saving &&
      !writesInFlight &&
      !dragBefore &&
      r.rev !== (S.t.rev ?? 0)
    ) {
      const top = r.history[0];
      S.conflict = { message: top ? conflictMessage(top.by, top.label) : "The edit changed somewhere else." };
    }
    emit();
  } catch {
    /* a transient poll failure isn't worth surfacing; the next tick tries again */
  }
}
// The history panel's "Show all": more than the default 10, without disturbing anything else the poll keeps.
export async function loadMoreHistory(limit = 50) {
  if (!S.pid) return;
  try {
    const r = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/status?limit=${limit}`);
    S.history = r.history;
    emit();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
}
// Reload drops this page's picture of the timeline for the server's; "keep mine" re-bases this page's own
// content onto the current revision and saves it, discarding the other change instead of being silently
// overwritten by it. Either way, resolvingConflict stays true for as long as that choice's own fetch/save is
// running, so the poll can't reflag a conflict against the rev this page is still holding mid-resolution, and
// the banner shows "Loading…" instead of buttons there's nothing useful to click a second time.
export async function resolveConflict(choice: "reload" | "keep") {
  if (!S.conflict || !S.pid) return;
  S.conflict = null;
  S.resolvingConflict = true;
  emit();
  if (choice === "reload") {
    dirty = false;
    await load(S.pid);
    S.resolvingConflict = false;
    if (S.error) {
      // load() failed and reported it on S.error rather than throwing: put Reload back, with the reason.
      S.conflict = { message: `Couldn't reload: ${S.error}` };
    } else {
      toast(`Loaded rev ${S.t?.rev ?? ""}`);
      // Check right away, rather than waiting up to POLL_MS, for a rev that landed while this load was running.
      void pollStatus();
    }
    emit();
    return;
  }
  try {
    const status = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/status`);
    if (S.t) S.t.rev = status.rev;
    dirty = true;
    await saveNow();
  } catch (e) {
    toast(`Couldn't keep this version: ${e instanceof Error ? e.message : e}`, { error: true });
  }
  S.resolvingConflict = false;
  void pollStatus();
  emit();
}

// ---------- changing the timeline, undo and redo ----------
// Undo/redo ultimately walk the Edit step's own persisted history (edit_history), so Claude's edits are in the
// same sequence as a person's own, labelled, and reachable after a reload. But waiting on a network round trip to
// undo the very thing just typed would be a real regression (and Darkroom's own save is debounced 500ms, so
// the most recent change may not even be saved yet) — so the single most recent local change has an instant,
// in-memory fast path, exactly like before this feature; only going further back reaches the server. The two
// paths can't collide: a local step is always "the current one," so there's nothing server-side yet to confuse
// it with until that step itself saves.
const t = () => S.t as Timeline;
let localUndo: Timeline | null = null; // one step back, instant — the state before the most recent local change
let localRedo: Timeline | null = null; // one step forward, instant — undoes the instant undo above
let redoTarget: { id: number; label: string } | null = null; // one step forward, from the server (beyond local)

function noteChange(before: Timeline) {
  localUndo = before;
  localRedo = null;
  redoTarget = null;
}

// Apply an edit. fn(t) changes the timeline; return false to cancel (nothing saved, no undo step).
export function change(fn: (t: Timeline) => unknown) {
  if (!S.t) return false;
  const before = clone(S.t);
  if (fn(S.t) === false) {
    S.t = before;
    return false;
  }
  normalizeEdit(S.t);
  if (JSON.stringify(S.t) === JSON.stringify(before)) return true;
  noteChange(before);
  dropGoneSelection();
  queueSave();
  emit();
  return true;
}

// For live drags: one undo step taken at the start, the timeline changed freely, then commit or cancel at the end.
let dragBefore: Timeline | null = null;
export function beginLive() {
  dragBefore = clone(t());
}
export function commitLive() {
  if (!dragBefore) return;
  normalizeEdit(t());
  if (JSON.stringify(S.t) !== JSON.stringify(dragBefore)) {
    noteChange(dragBefore);
    queueSave();
  }
  dragBefore = null;
  emit();
}
export function cancelLive() {
  if (dragBefore) S.t = dragBefore;
  dragBefore = null;
  emit();
}

export async function undo() {
  if (!S.t) return;
  if (localUndo) {
    localRedo = clone(S.t);
    S.t = localUndo;
    localUndo = null;
    dropGoneSelection();
    queueSave("Undo");
    return emit();
  }
  // Nothing local left to step back through: reach into the server's own history instead, one entry at a
  // time — pressing Undo again right after will undo the Undo itself unless a real edit happens in between.
  // A deeper multi-step walk through server history is a reasonable follow-up, not something this needed to solve.
  if (!S.pid) return;
  try {
    const status = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/status?limit=2`);
    if (status.rev !== (S.t.rev ?? 0)) {
      S.history = status.history;
      const top = status.history[0];
      S.conflict = { message: top ? conflictMessage(top.by, top.label) : "The edit changed somewhere else." };
      return emit();
    }
    const [current, prev] = status.history;
    if (!prev) return toast("Nothing to undo.");
    const entry = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/history/${prev.id}`);
    redoTarget = { id: current.id, label: current.label };
    await applyHistoryDoc(entry.doc, `Undo: "${current.label}"`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
}
export async function redo() {
  if (!S.t) return;
  if (localRedo) {
    localUndo = clone(S.t);
    S.t = localRedo;
    localRedo = null;
    dropGoneSelection();
    queueSave("Redo");
    return emit();
  }
  if (!redoTarget) return toast("Nothing to redo.");
  if (!S.pid) return;
  const target = redoTarget;
  redoTarget = null;
  try {
    const entry = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/history/${target.id}`);
    await applyHistoryDoc(entry.doc, `Redo: "${target.label}"`);
  } catch (e) {
    redoTarget = target;
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
}
async function applyHistoryDoc(doc: Timeline, label: string) {
  if (!S.pid || !S.t) return;
  const restored = normalizeEdit(clone(doc)) as Timeline;
  restored.rev = S.t.rev; // this page's base for the write; the server hands back the real new revision
  S.t = restored;
  dropGoneSelection();
  dirty = true;
  await saveNow(label);
  emit();
}
// S.history (refreshed on load and every poll, a few seconds stale at worst) has at least 2 entries exactly
// when there's a server-backed entry to undo to further back than the instant local step, if any.
export const canUndo = () => !!localUndo || S.history.length > 1;
export const canRedo = () => !!localRedo || !!redoTarget;

function dropGoneSelection() {
  for (const id of [...S.sel]) if (!t().items.some(i => i.id === id)) S.sel.delete(id);
}

// ---------- saving ----------
let saveTimer: ReturnType<typeof setTimeout> | null = null,
  saving: Promise<void> | null = null,
  dirty = false,
  pendingLabel = "Edit"; // what the debounced save (below) will label itself, set by queueSave's caller
export function queueSave(label = "Edit") {
  dirty = true;
  pendingLabel = label;
  S.saveState = "unsaved";
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), 500);
}
export async function saveNow(label?: string) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!dirty || !S.t || !S.pid) return;
  if (saving) await saving;
  dirty = false;
  const useLabel = label ?? pendingLabel;
  pendingLabel = "Edit";
  S.saveState = "saving";
  emit();
  saving = put(`/api/projects/${encodeURIComponent(S.pid)}/edit`, { timeline: clone(S.t), label: useLabel })
    .then((r: { rev: number }) => {
      if (S.t) S.t.rev = r.rev;
      S.saveState = dirty ? "unsaved" : "saved";
    })
    .catch((e: Error) => {
      dirty = true;
      S.saveState = "unsaved";
      // A conflict (409) means Claude or another tab wrote since this page last read the timeline: the server's
      // own message already names who and what, so it becomes the banner rather than a toast that could be missed.
      if (e instanceof ApiError && e.status === 409) S.conflict = { message: e.message };
      else toast(`Your edit wasn't saved: ${e.message}`, { error: true });
    })
    .finally(() => {
      saving = null;
      emit();
    });
  return saving;
}
// Leaving the page or closing the tab: send what's unsaved.
export function saveOnExit() {
  if (!dirty || !S.t || !S.pid) return;
  const body = JSON.stringify({ timeline: S.t });
  fetch(`/api/projects/${encodeURIComponent(S.pid)}/edit`, {
    method: "PUT",
    keepalive: body.length < 60000,
    headers: { "Content-Type": "application/json", "X-Darkroom-Build": BUILD },
    body,
  }).catch(() => {});
}

export async function resetTimeline() {
  if (!S.pid) return;
  await saveNow();
  // /edit/reset writes and labels its own history row server-side ("Reset to default"); Undo reaches it the
  // same way it reaches any other entry, nothing extra to record here.
  beginEditWrite();
  let r: { timeline: Timeline; library: LibItem[] };
  try {
    r = await post(`/api/projects/${encodeURIComponent(S.pid)}/edit/reset`, {});
  } finally {
    endEditWrite();
  }
  S.t = r.timeline;
  S.lib = r.library;
  S.sel.clear();
  S.time = 0;
  localUndo = null;
  localRedo = null;
  redoTarget = null;
  emit();
}

export const assetUrl = (file?: string | null) =>
  file && S.pid
    ? `/projects/${encodeURIComponent(S.pid)}/assets/${file.split("/").map(encodeURIComponent).join("/")}`
    : "";
export const selected = () => (S.t ? S.t.items.filter(i => S.sel.has(i.id)) : []);

// Clicking a timeline item or a Sounds row is a fresh pick: whatever the right panel was showing instead (casting,
// a script line, a new sound) stops being relevant. Doesn't touch S.sel itself - callers set that separately.
export function clearPickers() {
  S.pickingVoice = null;
  S.pickingLine = null;
  S.addingSound = false;
}
