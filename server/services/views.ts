// Views: the pictures that go with a character (side and back views, expressions) or a location (other views
// of the place), each sent with every shot it's in. "+" on either page adds an empty one; it is then uploaded, pasted,
// chosen from the film, or drawn from its sheet or location picture and a few words. Both owners work the same way.
import crypto from "node:crypto";
import type { Character, Film, Location, View } from "../../shared/types.js";
import { MAIN } from "../../shared/cast.js";
import { filmPictures } from "../../shared/attach.js";
import * as gemini from "../providers/gemini.js";
import { GEMINI, MOCK, RATES } from "../config.js";
import { HttpError } from "../lib/http.js";
import { errorText } from "../lib/errors.js";
import { ProviderError } from "../lib/retry.js";
import { parseDataUrl } from "../lib/fsx.js";
import { formatOf } from "../../shared/format.js";
import { composeView, type ViewOwner } from "../prompts/compose.js";
import { insertOutsideCopy, type OutsideAttach } from "../store/records.js";
import { addVersion, loadProject, mutate, overBudget, recordGeneration, recordFailedGeneration } from "./projects.js";
import { loadMedia, needMedia, saveAsset } from "./assets.js";
import { noteUpload } from "./records.js";

export type { ViewOwner };
const VIEW_ID = /^[\w-]{1,48}$/;
const making = new Set<string>();

// The character or location itself, never a copy: what's changed here is saved.
function ownerIn(q: Film, owner: ViewOwner, id: string): Character | Location {
  const x =
    owner === "loc"
      ? q.locations.find(l => l.id === id)
      : !id || id === MAIN
        ? q.character
        : (q.cast || []).find(c => c.id === id);
  if (!x) throw new HttpError(404, owner === "loc" ? "No such location." : "No such character.");
  return x;
}
const viewsOf = (x: Character | Location, owner: ViewOwner): View[] =>
  owner === "loc" ? (x as Location).refs : ((x as Character).views ||= []);
function viewIn(q: Film, owner: ViewOwner, id: string, viewId: string) {
  const x = ownerIn(q, owner, id),
    v = viewsOf(x, owner).find(y => y.id === viewId);
  if (!v) throw new HttpError(404, "No such view.");
  return { x, v };
}
// What a view's picture is drawn from: the sheet, or the location's picture.
const sourceOf = (x: Character | Location, owner: ViewOwner) =>
  owner === "loc" ? (x as Location).still.file : (x as Character).sheet;
const assetName = (owner: ViewOwner, id: string) =>
  owner === "loc" ? `${id}_view` : !id || id === MAIN ? "character_view" : `character_${id}_view`;
const recordId = (owner: ViewOwner, id: string, viewId: string) => `${owner}:${id}:${viewId}`;
const newViewId = () => `view-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// A view's picture in use: the last one kept as a version, the last failure over.
function putFile(v: View, file: string, how: string) {
  v.versions ||= [];
  if (v.file) addVersion(v.versions, v.file, "Earlier");
  addVersion(v.versions, file, how, how === "Uploaded" || how === "Chosen from the film" ? null : v.prompt || "");
  v.file = file;
  v.error = null;
}

// "+": an empty view, named by the page so it can open it at once.
export async function addView(projectId: string, owner: ViewOwner, id: string, viewId: string) {
  if (!VIEW_ID.test(viewId)) throw new HttpError(400, "That isn't a view id.");
  return mutate(projectId, (q: Film) => {
    const list = viewsOf(ownerIn(q, owner, id), owner);
    if (list.some(v => v.id === viewId)) throw new HttpError(409, "There's already a view with that id.");
    list.push({ id: viewId, file: null, caption: "", prompt: "", versions: [] });
  });
}

// A picture uploaded into a view, or, with no view named (a file dropped on the row), as a new one.
export async function uploadView(projectId: string, owner: ViewOwner, id: string, dataUrl: string, viewId?: string) {
  const media = parseDataUrl(dataUrl);
  if (!media || !media.mime.startsWith("image/")) throw new HttpError(400, "That file is not an image.");
  const p = await loadProject(projectId);
  if (viewId) viewIn(p, owner, id, viewId);
  else ownerIn(p, owner, id);
  const file = await saveAsset(projectId, owner === "loc" ? "settings" : "refs", assetName(owner, id), media);
  return mutate(projectId, (q: Film) => {
    let v: View;
    if (viewId) v = viewIn(q, owner, id, viewId).v;
    else {
      v = { id: newViewId(), file: null, caption: "", prompt: "", versions: [] };
      viewsOf(ownerIn(q, owner, id), owner).push(v);
    }
    putFile(v, file, "Uploaded");
    noteUpload(q, `${owner}view`, recordId(owner, id, v.id), file, media.buffer);
  });
}

// A picture the film already has, as this view (the picker on an empty view).
export function chooseView(projectId: string, owner: ViewOwner, id: string, viewId: string, file: string) {
  return mutate(projectId, (q: Film) => {
    if (!filmPictures(q).has(file)) throw new HttpError(404, "That picture isn't in this film.");
    putFile(viewIn(q, owner, id, viewId).v, file, "Chosen from the film");
  });
}

// One of its own earlier versions back in use.
export function useViewVersion(projectId: string, owner: ViewOwner, id: string, viewId: string, file: string) {
  return mutate(projectId, (q: Film) => {
    const { v } = viewIn(q, owner, id, viewId);
    if (!(v.versions || []).some(x => x.file === file))
      throw new HttpError(404, "That version is not one of this view's.");
    if (v.file && v.file !== file) addVersion((v.versions ||= []), v.file, "Earlier");
    v.file = file;
  });
}

export function removeView(projectId: string, owner: ViewOwner, id: string, viewId: string) {
  return mutate(projectId, (q: Film) => {
    const x = ownerIn(q, owner, id),
      kept = viewsOf(x, owner).filter(v => v.id !== viewId);
    if (owner === "loc") (x as Location).refs = kept;
    else (x as Character).views = kept;
  });
}

function checkMakeable(p: Film, owner: ViewOwner, id: string, viewId: string, note: string) {
  const { x, v } = viewIn(p, owner, id, viewId);
  if (note && !v.file) throw new HttpError(409, "There is no view to change yet.");
  if (!sourceOf(x, owner))
    throw new HttpError(
      409,
      owner === "loc"
        ? "Make the location's picture first; a view is drawn from it."
        : "Make the sheet first; a view is drawn from it.",
    );
  if (!note && !(v.prompt || "").trim()) throw new HttpError(409, "Write what this view shows first.");
  return { x, v };
}

// Draw a view from its sheet or location picture and its words, or change it by a note, as a sheet is made.
export async function generateView(projectId: string, owner: ViewOwner, id: string, viewId: string, note = "") {
  const key = `${projectId}:${recordId(owner, id, viewId)}`,
    fix = note.trim();
  if (making.has(key)) throw new HttpError(409, "This view is already being made.");
  const p = await loadProject(projectId),
    { x, v } = checkMakeable(p, owner, id, viewId, fix);
  const broke = overBudget(p, RATES.image, "This view");
  if (broke) throw new HttpError(402, broke);
  making.add(key);
  const started = Date.now();
  let promptForRecord = "",
    refsForRecord: { role?: string; label?: string; buffer: Buffer }[] = [];
  try {
    const c = composeView(p, owner, x, v, { note: fix });
    promptForRecord = c.prompt;
    const refs = await Promise.all(c.refs.map(r => needMedia(projectId, r.file, r.label || "A reference picture")));
    refsForRecord = c.refs.map((r, i) => ({ role: r.role, label: r.label, buffer: refs[i].buffer }));
    const img = await gemini.image({
      prompt: c.prompt,
      refs,
      projectId,
      aspect: formatOf(p),
      purpose: `${fix ? "edit" : "new"} view ${recordId(owner, id, viewId)}`,
    });
    const file = await saveAsset(projectId, owner === "loc" ? "settings" : "refs", assetName(owner, id), img);
    return await mutate(projectId, (q: Film) => {
      const it = viewIn(q, owner, id, viewId).v;
      putFile(it, file, fix ? `Fix: ${fix}` : it.file ? "New view from the prompt" : "Generated from the prompt");
      recordGeneration(q, {
        kind: `${owner}view`,
        itemId: recordId(owner, id, viewId),
        mode: fix ? "edit" : "new",
        fixText: fix || undefined,
        prompt: c.prompt,
        provider: "gemini",
        model: GEMINI.imageModel,
        params: { aspect: formatOf(p) },
        refs: c.refs.map((r, i) => ({ role: r.role, label: r.label, buffer: refs[i].buffer })),
        cost: RATES.image,
        note: `${fix ? "edit" : "new"} image view ${recordId(owner, id, viewId)}`,
        started,
        output: { file, buffer: img.buffer },
        requestId: img.requestId,
      });
    });
  } catch (e) {
    // Kept on the view, so the page says why under it after the toast has gone. Views never had a failed-generation
    // row (that was left out before; frames, sheets and clips had it, views didn't) — this closes that gap.
    await mutate(projectId, (q: Film) => {
      viewIn(q, owner, id, viewId).v.error = errorText(e);
      recordFailedGeneration(q, {
        kind: `${owner}view`,
        itemId: recordId(owner, id, viewId),
        mode: fix ? "edit" : "new",
        fixText: fix || undefined,
        prompt: promptForRecord,
        provider: "gemini",
        model: GEMINI.imageModel,
        params: { aspect: formatOf(p) },
        refs: refsForRecord,
        started,
        error: errorText(e),
        requestId: e instanceof ProviderError ? e.requestId : null,
      });
    }).catch(() => {});
    throw e;
  } finally {
    making.delete(key);
  }
}

// Copy prompt on a view: the exact prompt and the pictures to attach, in order.
export async function previewView(projectId: string, owner: ViewOwner, id: string, viewId: string, note = "") {
  const p = await loadProject(projectId),
    { x, v } = viewIn(p, owner, id, viewId),
    c = composeView(p, owner, x, v, { note });
  return {
    prompt: c.prompt,
    attach: c.refs.map(r => r.label),
    files: c.refs.map(r => ({ label: r.label, file: r.file || null, role: r.role })),
  };
}

// The prompt is on his clipboard: an open outside generation, as for any picture.
export async function recordViewCopy(projectId: string, owner: ViewOwner, id: string, viewId: string, note = "") {
  const { prompt, files } = await previewView(projectId, owner, id, viewId, note);
  const attach: OutsideAttach[] = [];
  for (const f of files) {
    const media = f.file ? await loadMedia(projectId, f.file) : null;
    attach.push({
      role: f.role || "",
      label: f.label || "",
      file: f.file,
      sha256: media ? crypto.createHash("sha256").update(media.buffer).digest("hex") : "",
    });
  }
  await insertOutsideCopy({
    film: projectId,
    kind: `${owner}view`,
    itemId: recordId(owner, id, viewId),
    fixText: note.trim() || null,
    prompt,
    attach,
    mock: MOCK,
  });
}
