// What the editor's buttons and CapCut's keys do: split, trims, delete, copy/paste, freeze, adding from the library,
// uploads, voiceover, and exporting the film to Post. All edits go through model.change() (undo, rules, save).
import { BUILD, get, post } from "../api.js";
import { toast } from "../util.js";
import { P, reload, render as renderApp } from "../store.js";
import {
  FPS,
  addTrack,
  duration,
  editPoints,
  end,
  freeTrack,
  freezeAt,
  insertMain,
  isMain,
  itemById,
  itemsOn,
  kindOf,
  len,
  mainIndexAt,
  newId,
  paste,
  r3,
  removeItems,
  setTransition,
  splitAt,
  trackById,
  trimTo,
  type CaptionWord,
  type EditItem,
  type Transition,
} from "/shared/edit.js";
import {
  S,
  beginEditWrite,
  change,
  clearPickers,
  emit,
  emitZoom,
  endEditWrite,
  load,
  redo,
  saveNow,
  selected,
  undo,
  type LibItem,
  type Voice,
} from "./model.js";
import * as pv from "./preview.js";
import * as contract from "./contract.js";
import { voiceIdOf, type CastRow } from "./voicecast.js";
import { clampZoom } from "./zoom.js";
import { listCaptionPresets } from "../components/captionPresets.js";

// ---------- commands ----------
let fitWidth = () => 1000;
export const setFitWidth = (fn: () => number) => {
  fitWidth = fn;
};
export function setZoom(pps: number) {
  const next = clampZoom(pps);
  if (next === S.pps) return;
  S.pps = next;
  emitZoom();
}

export type Command =
  | "split"
  | "trimLeft"
  | "trimRight"
  | "del"
  | "copy"
  | "cut"
  | "paste"
  | "dup"
  | "freeze"
  | "selectAll"
  | "snap"
  | "fit";

export function cmd(name: Command) {
  if (!S.t) return;
  const T = S.time,
    ids = [...S.sel];
  switch (name) {
    case "split": {
      let made: string[] = [];
      change(t => {
        made = splitAt(t, T, ids);
        return made.length ? undefined : false;
      });
      if (!made.length) toast("Put the playhead over a clip to split it.");
      break;
    }
    case "trimLeft":
    case "trimRight":
      change(t => trimTo(t, T, name === "trimLeft" ? "left" : "right", ids));
      break;
    case "del":
      if (ids.length) {
        change(t => removeItems(t, ids));
        S.sel.clear();
        emit();
      }
      break;
    case "copy":
    case "cut": {
      const items = selected();
      if (!items.length) return toast("Select something to copy.");
      S.clip = items.map(i => ({ ...structuredClone(i), fromMain: isMain(S.t!, i) }));
      if (name === "cut") change(t => removeItems(t, ids));
      toast(`${name === "cut" ? "Cut" : "Copied"} ${items.length} item${items.length === 1 ? "" : "s"}.`);
      break;
    }
    case "paste": {
      if (!S.clip) return toast("Nothing copied yet.");
      let made: string[] = [];
      change(t => {
        made = paste(t, S.clip!, T);
      });
      S.sel = new Set(made);
      emit();
      break;
    }
    case "dup": {
      const items = selected();
      if (!items.length) return;
      const at = Math.max(...items.map(i => i.start + len(i)));
      let made: string[] = [];
      change(t => {
        made = paste(
          t,
          items.map(i => ({ ...structuredClone(i), fromMain: isMain(t, i) })),
          at,
        );
      });
      S.sel = new Set(made);
      emit();
      break;
    }
    case "freeze": {
      const it = selected()[0];
      if (!it || it.type !== "video") return toast("Select a video clip to freeze a frame of it.");
      let id: string | null = null;
      change(t => {
        id = freezeAt(t, itemById(t, it.id)!, Math.min(Math.max(T, it.start), it.start + len(it) - 0.04), 2);
      });
      if (id) S.sel = new Set([id]);
      emit();
      break;
    }
    case "selectAll":
      S.sel = new Set(S.t.items.map(i => i.id));
      emit();
      break;
    case "snap":
      change(t => {
        t.settings.snap = !t.settings.snap;
      });
      toast(`Snapping ${S.t.settings.snap ? "on" : "off"}.`);
      break;
    case "fit":
      setZoom((fitWidth() - 40) / Math.max(1, duration(S.t)));
      break;
  }
}

export function setTrans(itemId: string, trans: Transition | null) {
  change(t => {
    const it = itemById(t, itemId);
    if (!it || !setTransition(t, it, trans)) return false;
  });
}

export function updateItem(itemId: string, patch: Partial<EditItem>) {
  change(t => {
    const it = itemById(t, itemId);
    if (!it) return false;
    Object.assign(it, patch);
  });
}

// Tie a sound to a main-track clip (the timeline's Tie toolbar button and the Inspector's Untie): the
// sound's start follows that clip's from here on, offset by how far apart they are right now. `to: null` is Untie.
// This UI only ever sets and clears `tie` — orphan is the server's call, made only when the tied clip is deleted.
// The Tie toolbar button and its key (T): exactly one sound and one main-track clip selected.
export function tieSelected() {
  if (!S.t) return;
  const items = selected();
  const sound = items.find(i => i.type === "audio"),
    main = items.find(i => i.id !== sound?.id && isMain(S.t!, i));
  if (items.length !== 2 || !sound || !main) return toast("Select a sound and a main-track clip, then Tie.");
  setTie(sound.id, main.id);
}
export function setTie(soundId: string, to: string | null) {
  change(t => {
    const it = itemById(t, soundId) as contract.SoundItem | undefined;
    if (!it) return false;
    if (!to) {
      it.tie = null;
      return;
    }
    const main = itemById(t, to);
    if (!main) return false;
    it.tie = { to, offset: r3(it.start - main.start) };
  });
}

// ↻ regenerate (Inspector's Sound panel): a fresh take from the same prompt, tied the same way. The
// old item stays on the timeline (nothing here deletes a placed sound) rather than being overwritten in place,
// since there's no versions list for sounds yet to fall back to.
export async function regenerateSound(itemId: string) {
  if (!S.pid || !S.t) return;
  const it = itemById(S.t, itemId) as contract.SoundItem | undefined;
  if (!it) return;
  const lib = S.lib.find(m => m.file === it.file);
  const prompt = it.prompt || lib?.text || "";
  if (!prompt) return toast("No prompt to regenerate from.");
  const role = contract.roleOf({ role: it.role, origin: lib?.origin });
  const kind: contract.SfxRequest["kind"] = role === "room" ? "room" : "effect";
  const r = await contract.requestSfx(S.pid, { text: prompt, kind, at: it.start, tieTo: it.tie?.to });
  if (S.pid) await load(S.pid);
  if (r?.media?.id) S.sel = new Set([r.media.id]);
  emit();
}

// ---------- adding things ----------
function itemFromLibrary(m: LibItem): EditItem {
  const dur = m.type === "image" ? m.dur || 3 : m.dur || 3;
  return {
    id: "",
    track: "",
    type: m.type,
    file: m.file,
    name: m.name,
    shotId: m.shotId ?? null,
    start: 0,
    in: 0,
    out: r3(dur),
    speed: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    opacity: 1,
    scale: 1,
    x: 0,
    y: 0,
    srcDur: m.type === "image" ? null : m.dur,
    hasAudio: !!m.hasAudio,
    thumb: m.thumb || null,
  };
}

// at: where it was dropped ({ track, time }), or nothing: video and pictures go into the main track at the playhead,
// audio onto a free audio track (voiceovers onto the Voiceover track when there's room).
export function addFromLibrary(libId: string, at?: { track?: string | null; time: number }) {
  const m = S.lib.find(x => x.id === libId);
  if (!m) return;
  const it = itemFromLibrary(m);
  change(t => {
    it.id = newId(t);
    const kind = kindOf(it.type),
      time = at ? at.time : S.time,
      tr = at && at.track ? trackById(t, at.track) : null;
    if (kind === "video" && (!tr || tr.main)) insertMain(t, it, mainIndexAt(t, time));
    else {
      it.start = r3(time);
      const prefer =
        tr && tr.kind === kind
          ? tr.id
          : kind === "audio"
            ? t.tracks.find(
                x => x.name === (m.origin === "vo" ? "Voiceover" : m.origin === "song" ? "Music" : "Sound effects"),
              )?.id
            : null;
      it.track = freeTrack(t, kind, it.start, len(it), [], prefer || null);
      t.items.push(it);
    }
  });
  S.sel = new Set([it.id]);
  emit();
}

export function addText(at?: { track?: string | null; time: number }) {
  const id = { v: "" };
  change(t => {
    const it: EditItem = {
      id: newId(t),
      track: "",
      type: "text",
      file: null,
      name: "Text",
      start: r3(at ? at.time : S.time),
      in: 0,
      out: 3,
      speed: 1,
      volume: 0,
      fadeIn: 0,
      fadeOut: 0,
      opacity: 1,
      scale: 1,
      x: 0,
      y: 0.3,
      srcDur: null,
      text: pv.textDefaults(),
    };
    const want =
      at?.track && trackById(t, at.track)?.kind === "text" ? at.track : t.tracks.find(x => x.kind === "text")?.id;
    it.track = freeTrack(t, "text", it.start, 3, [], want || null);
    t.items.push(it);
    id.v = it.id;
  });
  S.sel = new Set([id.v]);
  emit();
}

// Captions from a voiceover (or any audio already in the library): transcribed server side
// (ElevenLabs Scribe, server/providers/elevenlabs.ts), then placed the same way addText places a plain one, with
// its words and the last style saved as a preset (or textDefaults' plain look, highlighted, if none has been saved
// yet - this is a caption, so the whole point is a word to watch).
export async function addCaptionFromAudio(file: string, at?: { track?: string | null; time: number }) {
  if (!S.pid) return;
  const r = (await post(`/api/projects/${encodeURIComponent(S.pid)}/edit/transcribe`, { file })) as {
    words: CaptionWord[];
  };
  if (!r.words.length) return toast("Nothing came back to caption.");
  const words = r.words,
    content = words.map(w => w.text).join(" "),
    dur = Math.max(1, words[words.length - 1].end),
    last = listCaptionPresets().at(-1);
  const id = { v: "" };
  change(t => {
    const it: EditItem = {
      id: newId(t),
      track: "",
      type: "text",
      file: null,
      name: "Caption",
      start: r3(at ? at.time : S.time),
      in: 0,
      out: dur,
      speed: 1,
      volume: 0,
      fadeIn: 0,
      fadeOut: 0,
      opacity: 1,
      scale: 1,
      x: 0,
      y: 0.3,
      srcDur: null,
      text: { ...pv.textDefaults(), highlight: "#ffe066", ...last?.style, content },
      words,
    };
    const want =
      at?.track && trackById(t, at.track)?.kind === "text" ? at.track : t.tracks.find(x => x.kind === "text")?.id;
    it.track = freeTrack(t, "text", it.start, dur, [], want || null);
    t.items.push(it);
    id.v = it.id;
  });
  S.sel = new Set([id.v]);
  emit();
}

export function newTrack(kind: "audio" | "text" | "video") {
  change(t => {
    addTrack(t, kind);
    const tr = t.tracks.find(x => !t.items.some(i => i.track === x.id) && !x.keep && !x.main);
    if (tr) tr.keep = true;
  });
}

// Files from Finder: streamed to the server one by one, then into the library (and onto the timeline when dropped there).
// Flushes any pending timeline autosave first (that save and this upload both write the same Edit document), and
// marks this write in flight for as long as it's on the wire: the short poll (model.ts) must not read S.t.rev as
// stale and flag a conflict merely because this request — which can genuinely take a few hundred milliseconds
// (file I/O, probing) — hasn't come back yet.
export async function uploadFiles(files: File[], at?: { track?: string | null; time: number }) {
  if (!S.pid) return;
  await saveNow();
  for (const f of files) {
    toast(`Adding ${f.name}…`);
    beginEditWrite();
    let r: Response, j: { error?: string; library?: LibItem[]; media?: LibItem; rev?: number };
    try {
      r = await fetch(`/api/projects/${encodeURIComponent(S.pid)}/edit/upload`, {
        method: "POST",
        headers: {
          "Content-Type": f.type || "application/octet-stream",
          "X-Filename": encodeURIComponent(f.name),
          "X-Darkroom-Build": BUILD,
        },
        body: f,
      });
      j = await r.json().catch(() => ({}));
    } finally {
      endEditWrite();
    }
    if (!r.ok) {
      toast(j.error || `Couldn't add ${f.name}.`, { error: true });
      continue;
    }
    S.lib = j.library ?? S.lib;
    if (S.t && j.rev != null) S.t.rev = j.rev; // this write bumped the edit's own revision too
    emit();
    if (at && j.media) addFromLibrary(j.media.id, at);
  }
}

// ---------- voiceover ----------
export async function findVoices(
  search = "",
): Promise<{ mine: Voice[]; library: Voice[]; usage: { used: number; limit: number } }> {
  return get(`/api/projects/${encodeURIComponent(S.pid!)}/edit/voices?search=${encodeURIComponent(search)}`);
}
// A real cast member's voice (Voices tab): the contract route directly, no fallback to the
// char-keyed /edit/voices route below (a deliberate choice) — a call made before the server branch merges just
// fails with the normal error toast. On success, reload the film so the cast list reflects the real, server-held
// ttsVoice once that field exists; nothing is mutated locally.
export async function setCastVoice(charId: string, v: Voice) {
  await contract.setCastVoice(S.pid!, charId, { id: v.id, name: v.name, ...(v.owner ? { owner: v.owner } : {}) });
  toast(`${v.name} now speaks for this character.`);
  await reload();
  renderApp();
}
// A voice for a speaker the lines couldn't match to a real cast member (an unnamed narrator, or a name that
// doesn't match anyone in the cast): there's no cast id the new route could take, so this keeps using the Edit
// document's own char-keyed voices map, exactly as before the redesign.
// Same reasoning as uploadFiles for both of these: flush any pending save first (same document), and mark the
// write in flight so the short poll doesn't read S.t.rev as stale while this request is still on the wire.
export async function chooseVoice(char: string, v: Voice) {
  await saveNow();
  beginEditWrite();
  let r: { voices: Record<string, { id: string; name: string }>; rev?: number };
  try {
    r = await post(`/api/projects/${encodeURIComponent(S.pid!)}/edit/voices`, {
      char,
      voice: { id: v.id, name: v.name, ...(v.owner ? { owner: v.owner } : {}) },
    });
  } finally {
    endEditWrite();
  }
  if (S.t) {
    S.t.voices = r.voices;
    if (r.rev != null) S.t.rev = r.rev;
  }
  emit();
  toast(`${v.name} now speaks for this character.`);
}
export async function speakLine(
  text: string,
  voice: string,
  opts: { model: string; stability: number; shotId?: string | number | null },
) {
  await saveNow();
  beginEditWrite();
  let r: { media: LibItem; library: LibItem[]; usage: { used: number; limit: number } | null; rev?: number };
  try {
    r = await post(`/api/projects/${encodeURIComponent(S.pid!)}/edit/voice`, { text, voice, ...opts });
  } finally {
    endEditWrite();
  }
  S.lib = r.library;
  if (S.t && r.rev != null) S.t.rev = r.rev;
  emit();
  return r as { media: LibItem; usage: { used: number; limit: number } | null };
}
// A sound's approve/reject mark (Sounds tab): the contract route directly, no local-only state —
// a call made before the server branch merges just fails with the normal error toast and the item's status
// stays whatever it already was. On success, re-read the Edit document so the mark reflects what the server
// actually holds, once that field exists.
export async function setItemStatus(itemId: string, status: contract.SoundStatus, reason?: string) {
  await contract.setItemStatus(S.pid!, itemId, status, reason);
  if (S.pid) await load(S.pid);
}
// "Describe a sound" (Sounds tab): places the new item at the playhead, tied to the main-track clip
// under it when there is one.
export async function requestSfx(text: string, kind: contract.SfxRequest["kind"]) {
  if (!S.pid || !S.t) return;
  const main = S.t.tracks.find(x => x.main);
  const tieTo = main ? itemsOn(S.t, main.id).find(i => i.start <= S.time && end(i) > S.time)?.id : undefined;
  const r = await contract.requestSfx(S.pid, { text, kind, at: S.time, tieTo });
  if (S.pid) await load(S.pid);
  if (r?.media?.id) S.sel = new Set([r.media.id]);
  emit();
}
// Video-conditioned foley: the clip under the playhead, same lookup requestSfx uses - foley always
// needs a real clip to send, unlike a room bed, so there's no bare-start fallback here.
export async function requestFoley(materialHint: string, numSamples: number) {
  if (!S.pid || !S.t) return;
  const main = S.t.tracks.find(x => x.main);
  const clipId = main ? itemsOn(S.t, main.id).find(i => i.start <= S.time && end(i) > S.time)?.id : undefined;
  if (!clipId) return toast("Move the playhead onto a clip first.", { error: true });
  const r = await contract.requestFoley(S.pid, { clipId, materialHint: materialHint || undefined, numSamples });
  if (S.pid) await load(S.pid);
  if (r?.items?.[0]?.id) S.sel = new Set(r.items.map((it: { id: string }) => it.id));
  emit();
}
// A line's Make/Again: the right panel's own action once a line is selected (S.pickingLine). Opens
// the voice picker instead when the row has none yet, same as before.
export async function sayLine(key: string, text: string, row: CastRow, shotId: string | number | null) {
  const film = P();
  const legacyVoices = S.t?.voices || {};
  const id = voiceIdOf(film, legacyVoices, row);
  if (!id) {
    S.pickingVoice = row;
    return emit();
  }
  S.voiceBusy = key;
  emit();
  try {
    await speakLine(text, id, { model: S.voiceModel || S.model, stability: S.voiceStability, shotId });
    toast("Take ready. It's at the playhead if you Add it, or drag it from the Sounds tab's imports.");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
  S.voiceBusy = null;
  emit();
}
// Casting a row: a real cast member goes through setCastVoice above, a legacy speaker through
// chooseVoice - same split those two already draw.
export async function pickVoiceFor(row: CastRow, v: Voice) {
  if (v.preview) S.voicePreviews = { ...S.voicePreviews, [row.key]: v.preview };
  if (row.charId) await setCastVoice(row.charId, v);
  else await chooseVoice(row.key, v);
}

// ---------- export ----------
// Render the timeline to the film's final video. It goes straight to Post.
export async function exportFilm() {
  if (!S.pid) return;
  await saveNow();
  pv.pause();
  try {
    const texts = await pv.textImages();
    const r = await post(`/api/projects/${encodeURIComponent(S.pid)}/edit/render`, { texts });
    S.render = r.render;
    emit();
    pollRender();
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
}
async function pollRender() {
  if (!S.pid) return;
  const r = await get(`/api/projects/${encodeURIComponent(S.pid)}/edit/render`).catch(() => null);
  if (!r) return;
  S.render = r.render;
  emit();
  if (r.render && r.render.status === "running") return void setTimeout(pollRender, 600);
  if (r.render && r.render.status === "done") {
    toast("Exported. The film is on Post, ready to post.");
    await reload();
    renderApp();
  } else if (r.render && r.render.status === "failed") toast(r.render.message, { error: true });
}

// The old CapCut folder, still there if it's ever needed.
export async function exportFolder() {
  if (!S.pid) return;
  try {
    const r = await post(`/api/projects/${encodeURIComponent(S.pid)}/export`, {});
    toast(`Folder written: ${r.folder}`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
}

export const reloadEditor = () => S.pid && load(S.pid);

// ---------- keyboard: CapCut's keys (⌘ on a Mac, Ctrl elsewhere) ----------
export const KEYS: [string, string][] = [
  ["Space", "Play / pause"],
  ["⌘B", "Split at the playhead"],
  ["Q / W", "Delete left / right of the playhead"],
  ["⌫", "Delete (the main track closes the gap)"],
  ["⌘C / ⌘X / ⌘V", "Copy / cut / paste at the playhead"],
  ["⌘D", "Duplicate"],
  ["⌘Z / ⇧⌘Z", "Undo / redo"],
  ["⌘A", "Select all"],
  ["← / →", "One frame back / forward"],
  ["⇧← / ⇧→", "One second"],
  ["↑ / ↓", "Previous / next cut"],
  ["Home / End", "Start / end"],
  ["⌘= / ⌘−", "Zoom the timeline"],
  ["⇧Z", "Fit the timeline"],
  ["N", "Snapping on / off"],
  ["T", "Tie the selected sound to the selected clip"],
  ["⌘E", "Export to Post"],
];

export function keydown(e: KeyboardEvent) {
  if (!S.t || document.querySelector("[data-modal]")) return; // the Walkthrough is open over the editor
  const a = document.activeElement as HTMLElement | null;
  if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) {
    if (e.key === "Escape") a.blur();
    return;
  }
  const mod = e.metaKey || e.ctrlKey,
    k = e.key.toLowerCase(),
    frame = 1 / FPS;
  const handled = (() => {
    if (mod && k === "z" && !e.shiftKey) return (undo(), true);
    if (mod && ((k === "z" && e.shiftKey) || k === "y")) return (redo(), true);
    if (mod && k === "b") return (cmd("split"), true);
    if (mod && k === "c") return (cmd("copy"), true);
    if (mod && k === "x") return (cmd("cut"), true);
    if (mod && k === "v") return (cmd("paste"), true);
    if (mod && k === "d") return (cmd("dup"), true);
    if (mod && k === "a") return (cmd("selectAll"), true);
    if (mod && k === "s") return (saveNow().then(() => toast("Saved.")), true);
    if (mod && k === "e") return (exportFilm(), true);
    if (mod && (k === "=" || k === "+")) return (setZoom(S.pps * 1.4), true);
    if (mod && k === "-") return (setZoom(S.pps / 1.4), true);
    if (mod) return false;
    if (k === " ") return (pv.toggle(), true);
    if (k === "q") return (cmd("trimLeft"), true);
    if (k === "w") return (cmd("trimRight"), true);
    if (k === "backspace" || k === "delete") return (cmd("del"), true);
    if (k === "escape") return (S.sel.clear(), clearPickers(), emit(), true);
    if (k === "n") return (cmd("snap"), true);
    if (k === "t") return (tieSelected(), true);
    if (k === "z" && e.shiftKey) return (cmd("fit"), true);
    if (k === "arrowleft") return (pv.seek(S.time - (e.shiftKey ? 1 : frame)), true);
    if (k === "arrowright") return (pv.seek(S.time + (e.shiftKey ? 1 : frame)), true);
    if (k === "arrowup") {
      const p = editPoints(S.t!)
        .filter(x => x < S.time - 0.5 / FPS)
        .pop();
      return (pv.seek(p ?? 0), true);
    }
    if (k === "arrowdown") {
      const p = editPoints(S.t!).find(x => x > S.time + 0.5 / FPS);
      return (pv.seek(p ?? duration(S.t!)), true);
    }
    if (k === "home") return (pv.seek(0), true);
    if (k === "end") return (pv.seek(duration(S.t!)), true);
    return false;
  })();
  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}
// A button keeps focus after a click, and Space on a focused button clicks it again on key-up: that would play and
// pause in one press. The editor's Space is play/pause, so the button's own Space is cancelled.
export function keyup(e: KeyboardEvent) {
  if (e.key === " " && (document.activeElement as HTMLElement)?.tagName === "BUTTON") e.preventDefault();
}
