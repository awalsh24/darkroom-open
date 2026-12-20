// Stills: location stills and shot key frames. Generate, fix, zoom, copy, upload, approve, restore.
import type {
  Film,
  Frame,
  ItemId,
  Kind,
  Location,
  Picture,
  RefFile,
  SheetRef,
  SheetReview,
  Shot,
  Version,
} from "../../shared/types.js";
import * as gemini from "../providers/gemini.js";
import { GEMINI, MOCK, RATES } from "../config.js";
import { HttpError } from "../lib/http.js";
import { errorText } from "../lib/errors.js";
import { ProviderError } from "../lib/retry.js";
import { parseDataUrl } from "../lib/fsx.js";
import { matteFrame } from "./matte.js";
import { applyReject, noteOutcome, noteUpload, recordKind, undoReject } from "./records.js";
import { insertOutsideCopy, type OutsideAttach } from "../store/records.js";
import crypto from "node:crypto";
import {
  composeImage,
  composeZoom,
  composeEndFrame,
  composeMidFrame,
  refPlan,
  baseOf,
  baseFile,
  baseMissing,
  type ComposeKind,
  type Ref,
} from "../prompts/compose.js";
import {
  needsPrompt,
  contRef,
  contSource,
  isCopy,
  locWaitingText,
  midWaitingText,
  promptOf,
  waitingText,
} from "../../shared/frames.js";
import { isMidKind, midIndexOf } from "../../shared/clips.js";
import { ensureClipLastFrame } from "./clipframes.js";
import { formatOf } from "../../shared/format.js";
import {
  mutate,
  loadProject,
  findTarget,
  setFrameFile,
  addVersion,
  recordGeneration,
  recordFailedGeneration,
  overBudget,
  shotIndex,
  type GenerationInfo,
} from "./projects.js";
import { ensureLocal, saveAsset, needMedia, loadMedia } from "./assets.js";
import { imageSize } from "../lib/media.js";
import { MAIN } from "../../shared/cast.js";
import { locSheetRefs } from "../../shared/attach.js";

// The pictures in a reference list that exist as files (a crop made in the browser has none).
const filed = (refs: Ref[]): RefFile[] => refs.flatMap(r => (r.file ? [{ file: r.file, label: r.label }] : []));

const folderFor = (kind: Kind) => (kind === "loc" ? "settings" : "keyframes");
const baseName = (kind: Kind, item: Picture): string =>
  kind === "loc"
    ? String(item.id)
    : kind === "end"
      ? `shot-${item.id}-end`
      : isMidKind(kind)
        ? `shot-${item.id}-${kind}`
        : `shot-${item.id}`;

// What the Copy prompt button shows: the exact prompt and the images to attach, in order.
export async function preview(
  projectId: string,
  kind: ComposeKind,
  itemId: ItemId,
  opts: { mode?: string; note?: string } = {},
) {
  const p = await loadProject(projectId),
    { item } = findTarget(p, kind as Kind, itemId),
    shot = item as Shot;
  const c =
    kind === "end" && !opts.mode
      ? composeEndFrame(p, shot)
      : kind === "kf" && baseOf(shot) === "zoom"
        ? composeZoom(p, shot)
        : composeImage(p, kind, item, opts);
  // files: the pictures to attach in Gemini, in this order (the crop of a zoom has no file: it's made in the browser),
  // each with the role the prompt gives it.
  return {
    prompt: c.prompt,
    attach: c.refs.map(r => r.label),
    files: c.refs.map(r => ({ label: r.label, file: r.file || null, role: r.role })),
  };
}

// Copy prompt / Copy for Gemini was clicked and the text is on his clipboard: an open outside generation, with the exact
// prompt and the pictures to attach (each with its hash). The next upload on the card closes it (store/records.ts).
export async function recordCopy(
  projectId: string,
  kind: ComposeKind,
  itemId: ItemId,
  opts: { mode?: string; note?: string } = {},
) {
  const { prompt, files } = await preview(projectId, kind, itemId, opts);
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
    kind: recordKind(kind),
    itemId: String(itemId),
    fixText: opts.note?.trim() || null,
    prompt,
    attach,
    mock: MOCK,
  });
}

// The mode Generate really runs: asked for a new key frame, a shot built on a copy base is copied and one built on a
// zoom base is zoomed.
export function modeOf(kind: Kind, shot: Shot, mode = "new"): string {
  if (kind !== "kf" || mode !== "new") return mode;
  const b = baseOf(shot);
  return isCopy(b) ? "copy" : b === "zoom" ? "zoom" : mode;
}

export interface Refusal {
  status: number;
  message: string;
}

// Every reason Generate would refuse to make this picture from the film as it is now, in the order Generate checks
// them, without changing anything. Generate refuses with the first; frame_preview (the MCP) reports them all, so the
// two can't drift. What only the request carries (a fix's note, a zoom's crop) Generate checks on its own.
export function refusals(p: Film, kind: Kind, itemId: ItemId, asked = "new"): Refusal[] {
  const { item, frame } = findTarget(p, kind, itemId),
    shot = item as Shot,
    mode = modeOf(kind, shot, asked);
  const out: Refusal[] = [];
  const no = (message: string, status = 409) => out.push({ status, message });

  if (frame.status === "working") no("This picture is already being made.");
  if (kind === "kf" && asked === "new") {
    const miss = baseMissing(p, shot) || waitingText(p, shot);
    if (miss) no(miss.startsWith("Waiting") ? `${miss}: approve its picture first.` : miss);
  }
  if (kind === "loc" && asked === "new") {
    const wait = locWaitingText(p, item as Location);
    if (wait) no(`${wait}: approve its picture first.`);
  }
  // A copy sends nothing and costs nothing.
  if (mode === "copy") return out;
  if (kind === "end" && mode === "new" && !shot.frame.file)
    no("Make this shot's first frame first; the last frame is drawn from it.");
  if (isMidKind(kind) && mode === "new") {
    const wait = midWaitingText(shot, kind);
    if (wait) no(wait);
  }
  if (mode === "new" && needsPrompt(kind, item, "new"))
    no(
      kind === "end"
        ? "Describe the last frame first."
        : isMidKind(kind)
          ? "Describe this middle frame first."
          : "This has no image prompt yet. Ask Claude to add it to the plan, or type it in the box.",
    );
  else if (mode === "zoom" && needsPrompt(kind, item, "zoom"))
    no("Describe what the zoomed frame should show, or write the image prompt.");
  else if (mode !== "edit" && mode !== "zoom" && kind !== "end" && !isMidKind(kind) && !promptOf(kind, item).trim())
    no("This prompt is empty. Write or load a prompt first.");
  if (mode === "edit" && !frame.file) no("There is no image to fix yet.");
  const broke = overBudget(p, RATES.image, "This image");
  if (broke) no(broke, 402);
  return out;
}

// mode: "new" | "edit" | "zoom" | "copy". crop: data URL (zoom only). note: text (edit only).
export async function generate(
  projectId: string,
  kind: Kind,
  itemId: ItemId,
  { mode = "new", note = "", crop = null }: { mode?: string; note?: string; crop?: string | null } = {},
) {
  let p = await loadProject(projectId);
  const { item } = findTarget(p, kind, itemId),
    shot = item as Shot;

  const asked = mode;
  const [refused] = refusals(p, kind, itemId, asked);
  if (refused) throw new HttpError(refused.status, refused.message);
  mode = modeOf(kind, shot, asked);
  if (mode === "edit" && !note.trim()) throw new HttpError(400, "Type what should change, then click Apply fix.");
  if (mode === "zoom" && !crop) throw new HttpError(400, "No crop received. Set the zoom box and try again.");
  if (mode === "copy") {
    const b = baseOf(shot),
      src = baseFile(p, shot, b) || "";
    return mutate(projectId, (q: Film) => {
      const t = findTarget(q, kind, itemId);
      setFrameFile(
        t.frame,
        src,
        b === "copyPrev" ? `Same picture as shot ${shotIndex(q, item.id)}` : "Same picture as the location still",
        { linked: b === "copyPrev" ? "prev" : "loc", promptUsed: item.prompt },
      );
    });
  }
  // A shot with a continuity reference: pull that shot's clip's real last frame first, if there is one.
  if (kind === "kf" && mode === "new" && contSource(p, shot)) {
    try {
      p = await ensureClipLastFrame(projectId, p, contSource(p, shot));
    } catch (e) {
      console.warn(errorText(e));
    }
  }
  // Claim the picture under the film's lock: a second click that got past the first look is refused here, not paid twice.
  await mutate(projectId, (q: Film) => {
    const [late] = refusals(q, kind, itemId, asked);
    if (late) throw new HttpError(late.status, late.message);
    const t = findTarget(q, kind, itemId);
    t.frame.status = "working";
    t.frame.error = null;
  });

  const started = Date.now();
  let promptForRecord = "",
    refsForRecord: { role?: string; label?: string; buffer: Buffer }[] = [];
  try {
    const c =
      mode === "zoom"
        ? composeZoom(p, shot)
        : kind === "end" && mode === "new"
          ? composeEndFrame(p, shot)
          : isMidKind(kind) && mode === "new"
            ? composeMidFrame(p, shot, midIndexOf(kind))
            : composeImage(p, kind, item, { mode, note });
    promptForRecord = c.prompt;
    const refs = await Promise.all(
      c.refs.map(r => needMedia(projectId, r.file ?? crop, r.label || "A reference picture")),
    );
    refsForRecord = c.refs.map((r, i) => ({ role: r.role, label: r.label, buffer: refs[i].buffer }));
    const img = await gemini.image({
      prompt: c.prompt,
      refs,
      projectId,
      aspect: formatOf(p),
      purpose: `${mode} ${kind} ${itemId}`,
    });
    const file = await saveAsset(projectId, folderFor(kind), baseName(kind, item), img);
    return await mutate(projectId, (q: Film) => {
      const t = findTarget(q, kind, itemId);
      const change =
        mode === "edit"
          ? `Fix: ${note.trim()}`
          : mode === "zoom"
            ? `Zoomed ${Number((shot.zoom && shot.zoom.z) || 0).toFixed(1)}× into shot ${shotIndex(q, item.id)}'s frame`
            : t.frame.file
              ? "New image from the prompt"
              : "Generated from the prompt";
      const tShot = t.item as Shot;
      // A new result over one that was waiting for review: the earlier one was replaced (or fixed a little).
      if (t.frame.file && t.frame.status !== "approved")
        noteOutcome(q, kind, itemId, t.frame.file, mode === "edit" ? "small-fixed" : "replaced");
      const b = kind === "kf" ? baseOf(tShot) : null;
      const cont = kind === "kf" && mode === "new" ? contRef(p, tShot) : null;
      if (kind === "end") {
        tShot.endFrame = "own";
        tShot.endSource = "own";
      }
      t.frame.dims = null;
      setFrameFile(t.frame, file, change, {
        linked: null,
        promptUsed: promptOf(kind, t.item),
        base: b,
        baseUsed: b && mode === "new" ? baseFile(q, tShot, b) : t.frame.baseUsed || null,
        contUsed: cont ? cont.file : mode === "new" ? null : t.frame.contUsed || null,
        contKind: cont ? cont.kind : mode === "new" ? null : t.frame.contKind || null,
        // Every picture sent with it, so the card can say when one is added or removed later.
        refsUsed: mode === "new" ? filed(c.refs) : t.frame.refsUsed || null,
      });
      recordGeneration(q, {
        kind: recordKind(kind),
        itemId,
        mode,
        fixText: mode === "edit" ? note.trim() : undefined,
        prompt: c.prompt,
        provider: "gemini",
        model: GEMINI.imageModel,
        params: { aspect: formatOf(p) },
        refs: c.refs.map((r, i) => ({ role: r.role, label: r.label, buffer: refs[i].buffer })),
        cost: RATES.image,
        note: `${mode} image ${kind} ${itemId}`,
        started,
        output: { file, buffer: img.buffer },
        requestId: img.requestId,
      });
    });
  } catch (e) {
    await mutate(projectId, (q: Film) => {
      const t = findTarget(q, kind, itemId);
      t.frame.status = t.frame.file ? "review" : "empty";
      t.frame.error = errorText(e);
      recordFailedGeneration(q, {
        kind: recordKind(kind),
        itemId,
        mode,
        fixText: mode === "edit" ? note.trim() : undefined,
        prompt: promptForRecord,
        provider: "gemini",
        model: GEMINI.imageModel,
        params: { aspect: formatOf(p) },
        refs: refsForRecord,
        started,
        error: errorText(e),
        requestId: e instanceof ProviderError ? e.requestId : null,
      });
    });
    throw e;
  }
}

export async function upload(
  projectId: string,
  kind: Kind,
  itemId: ItemId,
  dataUrl: string,
  label = "Uploaded",
  crop: { from?: string; box?: unknown } | null = null,
) {
  const media = parseDataUrl(dataUrl);
  if (!media || !media.mime.startsWith("image/")) throw new HttpError(400, "That file is not an image.");
  const p = await loadProject(projectId),
    { item } = findTarget(p, kind, itemId);
  const file = await saveAsset(projectId, folderFor(kind), baseName(kind, item) + "_upload", media);
  // Its shape, so the card can say when it doesn't match the film's frame (the landscape valley in a 9:16 film).
  const dims = imageSize(media.buffer);
  return mutate(projectId, (q: Film) => {
    const t = findTarget(q, kind, itemId);
    t.frame.dims = dims;
    if (kind === "end") {
      (t.item as Shot).endFrame = "own";
      (t.item as Shot).endSource = "own";
    }
    setFrameFile(t.frame, file, label, { linked: null, promptUsed: promptOf(kind, t.item), refsUsed: null });
    if (!crop) noteUpload(q, kind, itemId, file, media.buffer);
    // A crop remembers the full picture and the box, so cropping again starts from the original.
    t.frame.crop = crop?.from && crop.box ? { file, from: crop.from, box: crop.box } : null;
  });
}

// approve | unapprove | reject(reason) | unreject | clear | restore(file)
export async function action(
  projectId: string,
  kind: Kind,
  itemId: ItemId,
  { action, file, reason }: { action: string; file?: string; reason?: string },
) {
  // Approving a first frame swaps its colors (matte.ts), which reads the picture: on this Mac first.
  if (action === "approve") {
    const { frame } = findTarget(await loadProject(projectId), kind, itemId);
    await ensureLocal(projectId, [frame.file]);
  }
  return mutate(projectId, (q: Film) => {
    const { frame, item } = findTarget(q, kind, itemId);
    const was = frame.file;
    // Approving says "this picture is right as it is": it now stands for the current prompt and the pictures it would
    // be sent with, so no "prompt changed" / "reference changed" banner hangs over an approved picture.
    if (action === "approve") {
      if (!frame.file) throw new HttpError(409, "Nothing to approve yet.");
      frame.status = "approved";
      acceptAsIs(q, kind, item, frame);
      if (kind === "kf") matteFrame(q, item as Shot);
      // A style frame (December v2, playbook 4.6/12): approving one sets the film's style reference. It follows
      // this same style frame through its later approved versions too (frame.versions holds every earlier file of
      // this item), but never overwrites a reference that's since been promoted to a different one with "Use as style
      // reference" ("never swap automatically" still holds across style frames, just not within one).
      if (
        kind === "loc" &&
        (item as Location).styleFrame &&
        (!q.styleRef || frame.versions.some(v => v.file === q.styleRef))
      )
        q.styleRef = frame.file;
      noteOutcome(q, kind, itemId, was, "approved");
    } else if (action === "keep") {
      // The ✕ on "Prompt changed" after approval: stays approved, just stands for the prompt as it is now.
      if (frame.status !== "approved") throw new HttpError(409, "This isn't approved yet.");
      acceptAsIs(q, kind, item, frame);
    } else if (action === "unapprove") {
      frame.status = frame.file ? "review" : "empty";
      noteOutcome(q, kind, itemId, was, "unapproved");
    } else if (action === "reject") {
      if (!frame.file) throw new HttpError(409, "Nothing to reject yet.");
      frame.status = "review";
      applyReject(q, frame, frame.file, kind, itemId, reason);
    } else if (action === "unreject") {
      undoReject(q, frame, kind, itemId, "picture");
    } else if (action === "clear") {
      if (frame.file) addVersion(frame.versions, frame.file, "Earlier"); // a linked copy wasn't a version yet
      if (q.styleRef && q.styleRef === frame.file) q.styleRef = null;
      Object.assign(frame, { file: null, status: "empty", linked: null, error: null, lastChange: "Removed" });
      noteOutcome(q, kind, itemId, was, "cleared");
    } else if (action === "restore") {
      if (!file || (!frame.versions.some(v => v.file === file) && frame.file !== file))
        throw new HttpError(404, "That version is not in this item's history.");
      setFrameFile(frame, file, `Restored ${file.split("/").pop()}`, {
        linked: null,
        promptUsed: promptOf(kind, item),
      });
      frame.gen--; // restoring is not a new generation
      noteOutcome(q, kind, itemId, file, "restored");
    } else throw new HttpError(400, `Unknown action "${action}".`);
    frame.rev++;
  });
}

// Move things inside a picture: save the result as a new Version, the same way every other picture
// change is ("Moved" next to "Fix:", "Uploaded"...), and log the move's generation record in the same transaction
// as the save, since recordGeneration's spend line is only ever trusted alongside the film change it paid for.
// baseRev/baseFile are what moves.ts saw before it started the paid work: if the picture moved on since (another
// upload, a restore), the frame no longer matches and the move is refused here rather than overwriting it.
export function commitMove(
  projectId: string,
  kind: Kind,
  itemId: ItemId,
  { file, baseRev, baseFile, gen }: { file: string; baseRev: number; baseFile: string | null; gen: GenerationInfo },
) {
  return mutate(projectId, (q: Film) => {
    const t = findTarget(q, kind, itemId);
    if (t.frame.rev !== baseRev || t.frame.file !== baseFile)
      throw new HttpError(409, "This picture changed while moving something on it; nothing was saved. Try again.");
    t.frame.dims = null;
    setFrameFile(t.frame, file, "Moved", { linked: null, promptUsed: t.frame.promptUsed });
    recordGeneration(q, gen);
  });
}

// Record the current prompt, base, continuity and reference pictures as what this picture was made from.
export function acceptAsIs(q: Film, kind: Kind, item: Picture, frame: Frame) {
  frame.promptUsed = promptOf(kind, item);
  frame.refsUsed = filed(refPlan(q, kind, item));
  if (kind !== "kf") return;
  const shot = item as Shot,
    b = baseOf(shot);
  if (!isCopy(b)) {
    frame.base = b;
    frame.baseUsed = baseFile(q, shot, b) || frame.baseUsed || null;
  }
  const cont = contRef(q, shot);
  frame.contUsed = cont ? cont.file : null;
  frame.contKind = cont ? cont.kind : null;
}

export function setStyleRef(projectId: string, kind?: Kind | null, itemId?: ItemId | null) {
  return mutate(projectId, (q: Film) => {
    if (!kind) {
      q.styleRef = null;
      return;
    }
    const { frame } = findTarget(q, kind, itemId || "");
    q.styleRef = q.styleRef === frame.file ? null : frame.file;
  });
}

// set_film (mcp/tools.ts): styleRef takes effect on the live film at once, unlike every other plan field, which
// waits on a person's own Load click - the same immediacy "Use as style reference" (Animate) already has, just driven
// by a file instead of a click. Only an approved style frame's current picture may be named.
export function setStyleRefToFile(projectId: string, file: string) {
  return mutate(projectId, (q: Film) => {
    const root = q.locations.find(l => l.styleFrame && l.still.file === file && l.still.status === "approved");
    if (!root) throw new HttpError(400, `"${file}" isn't an approved style frame's current picture.`);
    q.styleRef = file;
  });
}

// A frame's own reference picture, uploaded. Picking an existing frame or setting is done on the page.
export async function addShotRef(projectId: string, shotId: ItemId, dataUrl: string) {
  const media = parseDataUrl(dataUrl);
  if (!media || !media.mime.startsWith("image/")) throw new HttpError(400, "That file is not an image.");
  const file = await saveAsset(projectId, "refs", `shot-${shotId}_ref`, media);
  return mutate(projectId, (q: Film) => {
    const s = q.shots.find(x => String(x.id) === String(shotId));
    if (!s) throw new HttpError(404, "No such shot.");
    (s.refs = s.refs || []).push({ file, caption: "" });
  });
}
// A picture uploaded for a location's prompt box to send, added to its attach list with no role yet. An older
// film's list starts from what it sent before (its views).
export const addLocationSheetRef = (projectId: string, locId: string, dataUrl: string) =>
  addUploadedRef(projectId, dataUrl, `${locId}_ref`, q => {
    const l = locIn(q, locId);
    if (l.sheetRefs === undefined) l.sheetRefs = locSheetRefs(l);
    return l;
  });
function locIn(q: Film, locId: string): Location {
  const l = q.locations.find(x => x.id === locId);
  if (!l) throw new HttpError(404, "No such location.");
  return l;
}
// A prop's reference sheet (several views of one object), sent with the shots that list the prop.
export async function setPropSheet(projectId: string, propId: string, dataUrl: string) {
  const media = parseDataUrl(dataUrl);
  if (!media || !media.mime.startsWith("image/")) throw new HttpError(400, "That file is not an image.");
  const file = await saveAsset(projectId, "refs", `prop_${propId}`, media);
  return mutate(projectId, (q: Film) => {
    const x = propIn(q, propId);
    putSheet(x, file, null, imageSize(media.buffer));
    addVersion(x.versions, file, "Uploaded");
    noteUpload(q, "prop", propId, file, media.buffer);
  });
}
// Take the sheet off a character, as ✕ on any picture does. It stays in the versions, to bring back.
export function removeCharacterSheet(projectId: string, cid: string | null | undefined = MAIN) {
  return mutate(projectId, (q: Film) => {
    const c = charIn(q, cid);
    c.sheet = null;
    c.locked = false;
  });
}
export function removePropSheet(projectId: string, propId: string) {
  return mutate(projectId, (q: Film) => {
    const x = (q.props || []).find(y => y.id === propId);
    if (x) Object.assign(x, { sheet: null, locked: false });
  });
}

// Put an earlier version of a sheet back in use. Only one of its own versions: nothing else can be pointed at.
// A different version in use waits for review, like a restored picture; what it was made with isn't known.
function useVersion(x: Sheeted, file: string) {
  if (!x.versions.some(v => v.file === file)) throw new HttpError(404, "That version is not one of this sheet's.");
  if (x.sheet !== file) putSheet(x, file, null);
}
export function usePropSheet(projectId: string, propId: string, file: string) {
  return mutate(projectId, (q: Film) => useVersion(propIn(q, propId), file));
}
export function useCharacterSheet(projectId: string, file: string, cid: string | null | undefined = MAIN) {
  return mutate(projectId, (q: Film) => useVersion(charIn(q, cid), file));
}

// A new sheet in use (made, uploaded or picked): it waits for review, like any new picture, and the last failure is
// over. refs: the pictures it was made with, so the page can say when they change; null when that isn't known.
// dims: its own pixel size, so the card can say when an upload isn't 16:9; null when picking an earlier version back
// in, since its size wasn't kept.
type Sheeted = SheetReview & { sheet: string | null; versions: Version[]; locked?: boolean };
function putSheet(x: Sheeted, file: string, refs: RefFile[] | null, dims: { w: number; h: number } | null = null) {
  x.sheet = file;
  x.locked = false;
  x.sheetError = null;
  x.refsUsed = refs;
  x.sheetDims = dims;
}

// Reject, its reason and Undo reject on a character or prop sheet, as on a picture: kept on the sheet itself
// (rejected while it equals the sheet in use) and in the outcome records. Approve stays the page's (its lock).
export function sheetAction(
  projectId: string,
  kind: SheetKind,
  id: string,
  { action, reason }: { action: string; reason?: string },
) {
  return mutate(projectId, (q: Film) => {
    const x = sheetOf(q, kind, id);
    const target = { file: x.sheet, rejected: x.rejected, rejectReason: x.rejectReason };
    if (action === "reject") {
      if (!x.sheet) throw new HttpError(409, "Nothing to reject yet.");
      x.locked = false;
      applyReject(q, target, x.sheet, kind, id, reason);
    } else if (action === "unreject") undoReject(q, target, kind, id, "picture");
    else if (action === "keep") {
      // The ✕ on "Prompt changed" after approval: stays locked, just stands for the prompt as it is now.
      if (!x.locked) throw new HttpError(409, "This isn't approved yet.");
      const made = x.versions.find(v => v.file === x.sheet);
      if (made) made.prompt = x.sheetPrompt;
      return;
    } else throw new HttpError(400, `Unknown action "${action}".`);
    Object.assign(x, { rejected: target.rejected, rejectReason: target.rejectReason });
  });
}

// The prop an upload or a version is for.
function propIn(q: Film, propId: string) {
  const x = (q.props || []).find(y => y.id === propId);
  if (!x) throw new HttpError(404, "No such prop.");
  return x;
}

// Which character an upload is for: the lead ("main", the default) or someone in the cast.
function charIn(q: Film, cid?: string | null) {
  if (!cid || cid === MAIN) return q.character;
  const c = (q.cast || []).find(x => x.id === cid);
  if (!c) throw new HttpError(404, "No such character.");
  return c;
}
const charFile = (cid: string | null | undefined, what: string) =>
  !cid || cid === MAIN ? `character${what}` : `character_${cid}${what}`;

// A picture uploaded for a character sheet or a prop sheet to attach, added to its attach list with no role yet.
async function addUploadedRef(
  projectId: string,
  dataUrl: string,
  name: string,
  sheetOf: (q: Film) => { sheetRefs?: SheetRef[] },
) {
  const media = parseDataUrl(dataUrl);
  if (!media || !media.mime.startsWith("image/")) throw new HttpError(400, "That file is not an image.");
  sheetOf(await loadProject(projectId));
  const file = await saveAsset(projectId, "refs", name, media);
  return mutate(projectId, (q: Film) => {
    const x = sheetOf(q);
    x.sheetRefs = [...(x.sheetRefs || []), { id: `file:${file}` }];
  });
}
export const addSheetRef = (projectId: string, dataUrl: string, cid: string | null | undefined = MAIN) =>
  addUploadedRef(projectId, dataUrl, charFile(cid, "_ref"), q => charIn(q, cid));
export const addPropSheetRef = (projectId: string, propId: string, dataUrl: string) =>
  addUploadedRef(projectId, dataUrl, `prop_${propId}_ref`, q => propIn(q, propId));
// Character sheet: save it as a new version waiting for review. No AI call: nothing reads a written description of the
// sheet (prompts attach the sheet itself, and Claude looks at it through the MCP), so one would only cost time.
export async function setCharacterSheet(projectId: string, dataUrl: string, cid: string | null | undefined = MAIN) {
  const media = parseDataUrl(dataUrl);
  if (!media || !media.mime.startsWith("image/")) throw new HttpError(400, "That file is not an image.");
  charIn(await loadProject(projectId), cid);
  const file = await saveAsset(projectId, "refs", charFile(cid, ""), media);
  return mutate(projectId, (q: Film) => {
    const c = charIn(q, cid);
    putSheet(c, file, null, imageSize(media.buffer));
    addVersion(c.versions, file, "Uploaded", c.sheetPrompt || null);
    noteUpload(q, "sheet", cid || MAIN, file, media.buffer);
  });
}

// Generate a character or prop sheet from its prompt: the exact prompt and pictures Copy prompt gives, sent to
// the same image model as frames. The new sheet waits for review, like an upload.
export type SheetKind = "sheet" | "prop";
const sheetsMaking = new Set<string>();
const sheetOf = (q: Film, kind: SheetKind, id: string) => (kind === "prop" ? propIn(q, id) : charIn(q, id));

// note: a small fix to the sheet as it is (Apply fix), the same as a frame's.
export async function generateSheet(projectId: string, kind: SheetKind, id: string, note = "") {
  const key = `${projectId}:${kind}:${id}`,
    fix = note.trim();
  if (sheetsMaking.has(key)) throw new HttpError(409, "This sheet is already being made.");
  const p = await loadProject(projectId),
    item = sheetOf(p, kind, id);
  if (fix && !item.sheet) throw new HttpError(409, "There is no sheet to fix yet.");
  if (!fix && !(item.sheetPrompt || "").trim())
    throw new HttpError(409, "This has no sheet prompt yet. Ask Claude to add it to the plan, or type it in the box.");
  const broke = overBudget(p, RATES.image, "This sheet");
  if (broke) throw new HttpError(402, broke);
  sheetsMaking.add(key);
  const started = Date.now();
  let promptForRecord = "",
    refsForRecord: { role?: string; label?: string; buffer: Buffer }[] = [];
  try {
    const c = composeImage(p, kind, item, fix ? { mode: "edit", note: fix } : {});
    promptForRecord = c.prompt;
    const refs = await Promise.all(c.refs.map(r => needMedia(projectId, r.file, r.label || "A reference picture")));
    refsForRecord = c.refs.map((r, i) => ({ role: r.role, label: r.label, buffer: refs[i].buffer }));
    const img = await gemini.image({
      prompt: c.prompt,
      refs,
      projectId,
      aspect: "16:9", // a sheet is always 16:9, whatever the film's own format
      purpose: `${fix ? "edit" : "new"} ${kind} ${id}`,
    });
    const file = await saveAsset(projectId, "refs", kind === "prop" ? `prop_${id}` : charFile(id, ""), img);
    return await mutate(projectId, (q: Film) => {
      const x = sheetOf(q, kind, id);
      const how = fix ? `Fix: ${fix}` : x.sheet ? "New sheet from the prompt" : "Generated from the prompt";
      if (x.sheet && !x.locked) noteOutcome(q, kind, id, x.sheet, fix ? "small-fixed" : "replaced");
      addVersion(x.versions, file, how, x.sheetPrompt);
      putSheet(x, file, filed(c.refs), imageSize(img.buffer));
      recordGeneration(q, {
        kind,
        itemId: id,
        mode: fix ? "edit" : "new",
        fixText: fix || undefined,
        prompt: c.prompt,
        provider: "gemini",
        model: GEMINI.imageModel,
        params: { aspect: "16:9" },
        refs: c.refs.map((r, i) => ({ role: r.role, label: r.label, buffer: refs[i].buffer })),
        cost: RATES.image,
        note: `${fix ? "edit" : "new"} image ${kind} ${id}`,
        started,
        output: { file, buffer: img.buffer },
        requestId: img.requestId,
      });
    });
  } catch (e) {
    // Kept on the sheet, so the page says why under the picture after the toast has gone (as a picture's error).
    await noteSheetError(projectId, kind, id, errorText(e));
    await mutate(projectId, (q: Film) => {
      recordFailedGeneration(q, {
        kind,
        itemId: id,
        mode: fix ? "edit" : "new",
        fixText: fix || undefined,
        prompt: promptForRecord,
        provider: "gemini",
        model: GEMINI.imageModel,
        params: { aspect: "16:9" },
        refs: refsForRecord,
        started,
        error: errorText(e),
        requestId: e instanceof ProviderError ? e.requestId : null,
      });
    }).catch(() => {}); // the sheet/film may already be gone; the error note above still landed
    throw e;
  } finally {
    sheetsMaking.delete(key);
  }
}
async function noteSheetError(projectId: string, kind: SheetKind, id: string, text: string) {
  try {
    await mutate(projectId, (q: Film) => {
      sheetOf(q, kind, id).sheetError = text;
    });
  } catch {
    /* the sheet is gone: nothing to note it on */
  }
}

// Source PDF with reference images: keep it, and pull out the script text.
export async function setSource(projectId: string, dataUrl: string) {
  const media = parseDataUrl(dataUrl);
  if (!media || media.mime !== "application/pdf") throw new HttpError(400, "That file is not a PDF.");
  const file = await saveAsset(projectId, "refs", "source", media);
  const text = await gemini.text({
    prompt:
      "Transcribe all the text in this document exactly, in order. After each place where a reference image appears, add one line in square brackets describing that image in detail (subject, palette, lighting, style) and what the surrounding text says it is a reference for. Output plain text only.",
    parts: [{ inline_data: { mime_type: media.mime, data: media.buffer.toString("base64") } }],
    projectId,
    purpose: "read source PDF",
  });
  return mutate(projectId, (q: Film) => {
    q.hasSource = true;
    q.sourceFile = file;
    q.script = text || q.script;
  });
}
