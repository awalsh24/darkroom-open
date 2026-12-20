// Move something inside a picture. Click it (or type a word) to find it, drag it to a new spot, scale it
// with a corner handle. Segment finds the thing (SAM 3, run live on click — cheap enough that it never claims the
// frame). Erase fills the hole it leaves, reading the picture around it (Bria), with a procedural mask only — no
// look word ever reaches a prompt here (the engine never names a look, story or film). The cut-out is pasted at the
// new spot locally, no model involved. An optional "Match light" pass (on by default) is the only other model call,
// and even its reply is pasted back only inside a thin band around the new spot — so everything outside the old
// hole, the new spot and that band is copied byte-for-byte from the original, checked on every move
// (server/lib/media.ts unchangedOutside), not just hoped for.
//
// Works on any picture with a Frame: a shot's key frame, its last frame, a middle frame, a setting's still — never a
// character or prop sheet, which keep a different shape with no Frame and no Version history to put "Moved" on.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Film, ItemId, Kind } from "../../shared/types.js";
import { GEMINI, LAYER_MODELS, RATES } from "../config.js";
import { HttpError } from "../lib/http.js";
import { errorText } from "../lib/errors.js";
import * as media from "../lib/media.js";
import * as fal from "../providers/fal.js";
import * as gemini from "../providers/gemini.js";
import { assetPath, assertBudget, findTarget, loadProject, mutate, recordGeneration } from "./projects.js";
import { ensureLocal, needMedia, saveAsset } from "./assets.js";
import { commitMove } from "./images.js";
import { recordKind } from "./records.js";

export interface Point01 {
  x: number;
  y: number;
}

// Every kind findTarget resolves to a Frame (shared/clips.js isMidKind covers mid0-2). Sheets and props
// (kind "sheet" | "prop") use a different shape entirely, so they're never reachable through this Kind type.
const MOVE_KINDS: Kind[] = ["kf", "loc", "end", "mid0", "mid1", "mid2"];
function checkKind(kind: Kind) {
  if (!MOVE_KINDS.includes(kind)) throw new HttpError(400, "Move doesn't work on this kind of picture.");
}

// How far a hole's mask is grown before erase (past the thing's own edge) and feathered (softened); how far a
// cut-out's own edge is feathered (smaller: it should still look like the same thing, just lifted); how wide the
// optional blend band is around the new spot. All in picture pixels, not fractions — tuned on 1080-ish frames.
const GROW_PX = 6,
  ERASE_FEATHER_PX = 4,
  CUTOUT_FEATHER_PX = 2,
  BLEND_BAND_PX = 28;

// A click becomes a box this wide (and tall), as a fraction of the picture's shorter side, for SAM 3 to refine into
// the thing's real edges (see previewSegment). Found in earlier testing: smaller boxes missed small props.
const CLICK_BOX_FRAC = 0.18;

const BLEND_PROMPT =
  "This picture had one thing cut out and pasted back in at a new spot, with the gap it left behind filled in to " +
  "match its surroundings. Looking only at the thin area right around where that thing sits now, adjust just its " +
  "lighting, shadow and color so they match the floor, wall or surface under and around it exactly. Change nothing " +
  "else anywhere in the picture: same camera, same everything else, pixel for pixel.";

// ---------- segment: click a thing, or type a word, and get back a mask to show and move ----------
// No lock on the frame (it changes nothing about it) and cheap enough ($0.005) to run on every click.
export async function previewSegment(
  projectId: string,
  kind: Kind,
  itemId: ItemId,
  sel: { point?: Point01; word?: string },
) {
  checkKind(kind);
  const word = sel.word?.trim() || null;
  if (!word && !sel.point) throw new HttpError(400, "Click the thing, or type a word for it.");
  const p = await loadProject(projectId);
  const { frame } = findTarget(p, kind, itemId);
  if (!frame.file) throw new HttpError(409, "There is no picture to click on yet.");
  assertBudget(p, LAYER_MODELS.segment.price, "Finding this thing");
  await ensureLocal(projectId, [frame.file]);
  const dims = media.imageDims(assetPath(projectId, frame.file));
  if (!dims) throw new HttpError(422, "Can't read this picture's size.");
  const image = await needMedia(projectId, frame.file, "The picture");
  // A click is never sent to SAM 3 as a bare point: earlier testing found fal's SAM 3 returns zero masks for
  // point_prompts alone, every time, on real pictures — only a box or a word ever found anything. So a click
  // becomes a small box around it (CLICK_BOX_FRAC of the picture's shorter side), which SAM 3 then refines into the
  // thing's real edges; a word (typed instead of, or alongside, a click) is sent as-is.
  const clickBox = sel.point
    ? (() => {
        const side = Math.min(dims.w, dims.h) * CLICK_BOX_FRAC,
          cx = sel.point!.x * dims.w,
          cy = sel.point!.y * dims.h;
        return {
          x_min: Math.max(0, cx - side / 2),
          y_min: Math.max(0, cy - side / 2),
          x_max: Math.min(dims.w, cx + side / 2),
          y_max: Math.min(dims.h, cy + side / 2),
        };
      })()
    : null;

  const started = Date.now();
  const result = await fal.segment({ image, box: clickBox, word, projectId, purpose: `segment ${kind} ${itemId}` });
  const maskFile = await saveAsset(projectId, "masks", `${kind}-${itemId}-mask`, result);
  const box = media.maskBBox(assetPath(projectId, maskFile));

  // Money was spent whether or not a mask came back worth using, so this is logged either way; only then do we
  // tell the caller it didn't land on anything.
  await mutate(projectId, (q: Film) => {
    recordGeneration(q, {
      kind: recordKind(kind),
      itemId,
      mode: "move-segment",
      prompt: word || `clicked at ${sel.point!.x.toFixed(3)}, ${sel.point!.y.toFixed(3)} (fractions of the picture)`,
      provider: "fal",
      model: LAYER_MODELS.segment.id,
      params: { point: sel.point ?? null, clickBox, word },
      refs: [{ role: "image", label: "The picture", buffer: image.buffer }],
      cost: LAYER_MODELS.segment.price,
      note: `find a thing to move, ${kind} ${itemId}`,
      started,
      output: { file: maskFile, buffer: result.buffer },
    });
  });
  if (!box) throw new HttpError(422, "Couldn't pick that out. Try clicking the middle of it, or a bigger part.");
  return { maskFile, box: { x: box.x / dims.w, y: box.y / dims.h, w: box.w / dims.w, h: box.h / dims.h } };
}

export interface MoveInput {
  maskFile: string;
  place: { x: number; y: number; scale: number }; // fractions: new top-left, and size relative to the mask's own box
  blend?: boolean; // default true (Match light pass), per the film's own decision — not the plan doc's off default
  // What the picture was when Move was opened on the page (captured client-side, before Segment even ran): the
  // guard against a change landing between then and Apply (an upload, a restore) compares against THIS, not
  // against whatever move() would otherwise load fresh when it starts — which, by the time Apply is clicked, is
  // already too late to notice a change that happened in between.
  expectedFile: string;
  expectedRev: number;
}

// Clamp a box to the picture, keeping its size (sliding it in from whichever edge it crossed) rather than cropping
// it, so erase/paste filters never see a box that runs past the canvas.
function clampBox(b: media.Box, bounds: { w: number; h: number }): media.Box {
  const w = Math.min(b.w, bounds.w),
    h = Math.min(b.h, bounds.h);
  return { x: Math.min(Math.max(0, b.x), bounds.w - w), y: Math.min(Math.max(0, b.y), bounds.h - h), w, h };
}

export async function move(projectId: string, kind: Kind, itemId: ItemId, input: MoveInput) {
  checkKind(kind);
  // Known up front (gemini.ready() is a plain config check, not a runtime one), so the budget check and the final
  // cost always agree with what the blend step actually does, never with what was merely asked for.
  const doBlend = input.blend !== false && gemini.ready();
  const baseFile = input.expectedFile,
    baseRev = input.expectedRev;
  const p0 = await loadProject(projectId);
  const { frame } = findTarget(p0, kind, itemId);
  if (!frame.file) throw new HttpError(409, "There is no picture to move anything on yet.");
  if (frame.status === "working") throw new HttpError(409, "This picture is already being made.");
  if (frame.rev !== baseRev || frame.file !== baseFile)
    throw new HttpError(409, "This picture changed since you opened Move. Reopen it and try again.");
  const moveCost = LAYER_MODELS.erase.price + (doBlend ? RATES.image : 0);
  assertBudget(p0, moveCost, "This move");

  // Claim the frame: any other change (a new upload, a restore) that lands while this runs is refused at the end,
  // not silently overwritten.
  await mutate(projectId, (q: Film) => {
    const t = findTarget(q, kind, itemId);
    if (t.frame.status === "working") throw new HttpError(409, "This picture is already being made.");
    if (t.frame.rev !== baseRev || t.frame.file !== baseFile)
      throw new HttpError(409, "This picture changed since you opened Move. Reopen it and try again.");
    t.frame.status = "working";
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darkroom-move-"));
  try {
    await ensureLocal(projectId, [baseFile, input.maskFile]);
    const srcFile = assetPath(projectId, baseFile),
      maskFile = assetPath(projectId, input.maskFile);
    const dims = media.imageDims(srcFile);
    if (!dims) throw new Error("Can't read this picture's size.");
    // The mask file on disk is the one source of truth for the original footprint — never the client's echoed box,
    // which may be stale or rounded.
    const origBox = media.maskBBox(maskFile);
    if (!origBox) throw new HttpError(422, "That mask doesn't mark anything. Click the thing again.");
    const place = clampBox(
      {
        x: Math.round(input.place.x * dims.w),
        y: Math.round(input.place.y * dims.h),
        w: Math.max(4, Math.round(origBox.w * input.place.scale)),
        h: Math.max(4, Math.round(origBox.h * input.place.scale)),
      },
      dims,
    );

    const grownMaskFile = path.join(dir, "grown-mask.png"),
      eraseMaskFile = path.join(dir, "erase-mask.png"),
      cutMaskFile = path.join(dir, "cutout-mask.png"),
      cutoutFile = path.join(dir, "cutout.png"),
      erasedFile = path.join(dir, "erased.png"),
      compositeFile = path.join(dir, "composite.png");

    if (
      !media.growMask(maskFile, grownMaskFile, GROW_PX) ||
      !media.featherMask(grownMaskFile, eraseMaskFile, ERASE_FEATHER_PX)
    )
      throw new Error("Couldn't prepare the erase mask.");
    if (!media.featherMask(maskFile, cutMaskFile, CUTOUT_FEATHER_PX))
      throw new Error("Couldn't soften the cut-out's edge.");
    if (!media.cutoutImage(srcFile, cutMaskFile, origBox, cutoutFile)) throw new Error("Couldn't lift the thing out.");

    const started = Date.now();
    const image = { buffer: fs.readFileSync(srcFile), mime: "image/png" };
    const eraseMask = { buffer: fs.readFileSync(eraseMaskFile), mime: "image/png" };
    const erased = await fal.erase({ image, mask: eraseMask, projectId, purpose: `erase ${kind} ${itemId}` });
    fs.writeFileSync(erasedFile, erased.buffer);

    // Earlier testing found Bria's reply differs from the original everywhere, not just inside the hole it was
    // asked to fill (a mean per-channel diff around 4, up to 247 at points, on real frames) — the model's own
    // promise is "the thing is gone", not "nothing else moved". So its reply is never used as the base picture:
    // only the (padded) hole itself is pasted from it onto a copy of the original, the same discipline already
    // used for the blend band below. holeFilled is the original, pixel for pixel, except inside that one region.
    const holeRegion = media.padBox(origBox, GROW_PX + ERASE_FEATHER_PX, dims);
    const holeFilledFile = path.join(dir, "hole-filled.png");
    if (!media.pasteRegion(srcFile, erasedFile, holeRegion, holeFilledFile, dims))
      throw new Error("Couldn't fill the hole it left behind.");

    if (!media.pasteBack(holeFilledFile, cutoutFile, place, compositeFile))
      throw new Error("Couldn't place the thing at its new spot.");

    let finalFile = compositeFile,
      blendModel: string | null = null,
      blendBuffer: Buffer | null = null;
    const band = media.padBox(place, BLEND_BAND_PX, dims);
    if (doBlend) {
      const compositeMedia = { buffer: fs.readFileSync(compositeFile), mime: "image/png" };
      const blended = await gemini.image({
        prompt: BLEND_PROMPT,
        refs: [compositeMedia],
        projectId,
        aspect: `${dims.w}:${dims.h}`,
        purpose: `blend ${kind} ${itemId}`,
      });
      const blendedFile = path.join(dir, "blended-raw.png");
      fs.writeFileSync(blendedFile, blended.buffer);
      finalFile = path.join(dir, "final.png");
      if (!media.pasteRegion(compositeFile, blendedFile, band, finalFile, dims))
        throw new Error("Couldn't blend the seam.");
      blendModel = GEMINI.imageModel;
      blendBuffer = blended.buffer;
    }

    // What the move was allowed to touch: the old hole (grown and feathered, plus a little slack for the blur) and
    // the new spot (or the wider blend band, when that ran). Checked for real, not assumed.
    const allowed = [
      media.padBox(origBox, GROW_PX + ERASE_FEATHER_PX + 2, dims),
      doBlend ? band : media.padBox(place, 2, dims),
    ];
    const outsideUnchanged = media.unchangedOutside(srcFile, finalFile, allowed);
    if (!outsideUnchanged)
      console.error(
        `move ${projectId} ${kind} ${itemId}: pixels outside the edit area changed — check the blend band and erase mask sizes.`,
      );

    const outBuffer = fs.readFileSync(finalFile);
    const outFile = await saveAsset(projectId, kind === "loc" ? "settings" : "keyframes", `${kind}-${itemId}-moved`, {
      buffer: outBuffer,
      mime: "image/png",
    });

    return await commitMove(projectId, kind, itemId, {
      file: outFile,
      baseRev,
      baseFile,
      gen: {
        kind: recordKind(kind),
        itemId,
        mode: "move",
        prompt: doBlend ? BLEND_PROMPT : "(no Match light pass)",
        provider: doBlend ? "fal+gemini" : "fal",
        model: `${LAYER_MODELS.erase.id}${blendModel ? `, ${blendModel}` : ""}`,
        params: { box: origBox, place, blend: doBlend, outsideUnchanged },
        refs: [
          { role: "image", label: "The picture", buffer: image.buffer },
          { role: "mask", label: "Where it erases", buffer: eraseMask.buffer },
          ...(blendBuffer ? [{ role: "blend", label: "Gemini's Match light pass", buffer: blendBuffer }] : []),
        ],
        cost: moveCost,
        note: `move a thing in ${kind} ${itemId}`,
        started,
        output: { file: outFile, buffer: outBuffer },
      },
    });
  } catch (e) {
    // Only clean up after ourselves: if the frame has since moved on (someone else's change got in while this ran),
    // its status is already whatever that change left it as, and this must not stomp on it.
    await mutate(projectId, (q: Film) => {
      const t = findTarget(q, kind, itemId);
      if (t.frame.rev === baseRev && t.frame.file === baseFile && t.frame.status === "working") {
        t.frame.status = t.frame.file ? "review" : "empty";
        t.frame.error = errorText(e);
      }
    }).catch(() => {});
    throw e;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
