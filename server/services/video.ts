// Clips: pick the model for the shot, send start (and end) frame + motion prompt to fal, and save the take to watch.
// Video jobs take minutes, so they run in the background and the page polls /jobs.
import path from "node:path";
import fs from "node:fs";
import type { Film, ItemId, MotionRequest, PendingClip, Routes, Shot } from "../../shared/types.js";
import { FAL, RATES, MOCK, type VideoModel } from "../config.js";
import * as fal from "../providers/fal.js";
import type { FalSubmission } from "../providers/fal.js";
import { HttpError } from "../lib/http.js";
import { errorText } from "../lib/errors.js";
import { ProviderError } from "../lib/retry.js";
import { composeMotion } from "../prompts/compose.js";
import { cameraToPrompt } from "../prompts/camera-wording.js";
import { cameraPreset } from "./camera-path.js";
import * as images from "./images.js";
import { endFile } from "../../shared/frames.js";
import { modelKey, billFor } from "../../shared/clips.js";
import { sizeOf } from "../../shared/format.js";
import { applyReject, noteOutcome, undoReject } from "./records.js";
import {
  mutate,
  loadProject,
  recordGeneration,
  recordFailedGeneration,
  assertBudget,
  listProjects,
  bumpRevision,
  assetPath,
} from "./projects.js";
import { ensureLocal, saveAsset, needMedia, fileAssetLater } from "./assets.js";
import { stripAudio, imageSize, cropVideo } from "../lib/media.js";
import { matteTake, rematte } from "./matte.js";

// The model for a shot and the length it will actually bill. A shot with a motion reference attached ("Act it
// out") always uses the one model built to take one (the "motion" tier, config.ts), regardless of its quality
// tier: that tier only matters for a shot with no reference. A still never animates, reference or not.
export function plan(shot: Shot, routes?: Partial<Routes>) {
  const motion = FAL.models.motion;
  if (shot.tier !== "still" && shot.reference && motion) {
    const { billed, cost } = billFor(motion, shot.reference.seconds, shot.res);
    return {
      key: "motion",
      model: { id: motion.id, label: motion.label },
      billed,
      cost: round(cost + (motion.extraFlat || 0)),
    };
  }
  const key = modelKey(shot, routes);
  if (!key) return { key: null, model: null, billed: 0, cost: 0 };
  const m = FAL.models[key],
    { billed, cost } = billFor(m, shot.dur, shot.res);
  return { key, model: { id: m.id, label: m.label }, billed, cost };
}

export function estimate(p: Film) {
  let video = 0;
  for (const s of p.shots) video += plan(s, p.models).cost;
  return { video: round(video), images: round((p.shots.length + p.locations.length) * RATES.image) };
}
const round = (n: number) => Math.round(n * 1000) / 1000;

// ---------- background jobs ----------
const jobs = new Map(); // key projectId:shotId -> { status, message, startedAt }
export const listJobs = (projectId: string) =>
  [...jobs.entries()]
    .filter(([k]) => k.startsWith(projectId + ":"))
    .map(([k, v]) => ({ shotId: k.split(":")[1], ...v }));

// A clip already sent to fal when the server stopped: wait for it again instead of losing it (and its cost).
export async function resumePending() {
  for (const { id } of await listProjects()) {
    const p = await loadProject(id);
    for (const s of p.shots) {
      if (!s.clip.pending) continue;
      const key = `${id}:${s.id}`;
      if (jobs.has(key) && jobs.get(key).status === "running") continue;
      jobs.set(key, { status: "running", message: "Picking up where it left off", startedAt: Date.now() });
      run(
        id,
        s.id,
        (msg: string) => {
          const j = jobs.get(key);
          if (j) j.message = msg;
        },
        { resume: s.clip.pending },
      )
        .then(() => jobs.set(key, { status: "done", message: "Done", endedAt: Date.now() }))
        .catch(e => jobs.set(key, { status: "failed", message: errorText(e), endedAt: Date.now() }));
    }
  }
}

export async function start(projectId: string, shotId: ItemId) {
  const key = `${projectId}:${shotId}`;
  if (jobs.has(key) && jobs.get(key).status === "running") throw new HttpError(409, "This clip is already being made.");
  const p = await loadProject(projectId),
    shot = find(p, shotId);
  // A take already sent to fal is still coming (and paid for): never send a second one on top of it.
  if (shot.clip.pending)
    throw new HttpError(
      409,
      "This shot's last take is still on fal. Darkroom is picking it up; wait for it to arrive.",
    );
  if (shot.tier === "still")
    throw new HttpError(409, "Still shots need no video. Their frame goes straight to the edit.");
  // An approved clip is never replaced by a stray click: unapprove it first.
  if (shot.clip.status === "approved")
    throw new HttpError(409, "This clip is approved. Unapprove it first to make a new take.");
  if (!shot.frame.file) throw new HttpError(409, "This shot needs an approved key frame first.");
  if (!(shot.motion || "").trim()) throw new HttpError(409, "This shot has no motion prompt.");
  if (shot.endFrame === "own" && !endFile(shot))
    throw new HttpError(
      409,
      "This shot is set to its own last frame, but it doesn't have one yet. Draw or upload it first, or switch to No last frame.",
    );
  if (shot.endFrame === "own" && shot.end.status !== "approved")
    throw new HttpError(409, "Approve this shot's last frame first (click it on Animate, or open it on Frames).");
  assertBudget(p, plan(shot, p.models).cost, "This clip");
  jobs.set(key, { status: "running", message: "Starting", startedAt: Date.now() });
  run(projectId, shotId, (msg: string) => {
    const j = jobs.get(key);
    if (j) j.message = msg;
  })
    .then(() => jobs.set(key, { status: "done", message: "Done", endedAt: Date.now() }))
    .catch(e => jobs.set(key, { status: "failed", message: errorText(e), endedAt: Date.now() }));
  return { started: true };
}

// Every video model refuses a start/end frame below some minimum (fal's own error is raw JSON, no plain message).
// fal doesn't document a per-model number for any of today's models, so this is one conservative floor for all of
// them rather than five guessed figures; tighten it per model if a real one ever actually fails below this and
// still gets through.
const MIN_CLIP_FRAME_PX = 300;
function checkFrameSize(label: string, buf: Buffer) {
  const dims = imageSize(buf);
  if (dims && (dims.w < MIN_CLIP_FRAME_PX || dims.h < MIN_CLIP_FRAME_PX))
    throw new HttpError(
      409,
      `${label} is only ${dims.w}×${dims.h}px, needs at least ${MIN_CLIP_FRAME_PX}×${MIN_CLIP_FRAME_PX} - recrop it bigger.`,
    );
}

// Build the fal request for one model. Parameters a model doesn't take are left out.
export function buildInput(m: VideoModel, req: MotionRequest, billed: number, shot: Shot) {
  const input: Record<string, unknown> = {
    prompt: req.prompt,
    duration: m.numericDuration ? billed : String(billed),
    ...(m.extra || {}),
  };
  if (m.resolutions) input.resolution = shot.res || m.defaultRes;
  if (m.negativeParam) input[m.negativeParam] = req.negative;
  if (m.cameraFixedParam && shot.camLocked) input[m.cameraFixedParam] = true;
  // Path control (today only H3 Max): the move is a real value, not prose. This only runs once a
  // shot has already landed on this model, which only happens by its own explicit tier (shared/clips.ts routeOf) —
  // never by move type alone — so reaching here with no usable move is a plan/data problem, not a routing one.
  if (m.cameraControl === "path") {
    if (!shot.camera || shot.camera.type === "locked")
      throw new HttpError(409, `${m.label} needs a camera move to send: set this shot's camera field first.`);
    input[m.cameraParam || "free_camera_preset"] = cameraPreset(shot.camera);
  }
  return input;
}

// A paid clip must survive its model leaving the list, so resuming falls back to what was recorded when it was sent.
function retired(resume: PendingClip | null): VideoModel {
  if (!resume) throw new HttpError(409, "This shot has no model for its tier.");
  return { id: resume.modelId, label: resume.modelId } as VideoModel;
}

// One take: send it, save it, and leave it to watch. There is no automatic check: it was wrong as often as
// it was right, so the person watching decides.
async function run(
  projectId: string,
  shotId: ItemId,
  say: (message: string) => void,
  { resume = null }: { resume?: PendingClip | null } = {},
) {
  await mutate(projectId, (q: Film) => {
    const s = find(q, shotId);
    s.clip.status = "working";
    s.clip.error = null;
    s.clip.advice = "";
  });
  const started = Date.now();
  // Filled in as the call progresses, so a failure partway through can still leave a useful record: whatever is
  // known at the point it broke, never a guess at what wasn't reached yet.
  let recModel = "unknown",
    recTier: string | null = null,
    recPrompt = "",
    recParams: Record<string, unknown> = {},
    recRefs: { role?: string; label?: string; buffer: Buffer }[] = [];
  try {
    const p = await loadProject(projectId),
      shot = find(p, shotId);
    recTier = shot.tier ?? null;
    // Resuming: use exactly what was sent (model, length, cost, prompt, frames), not today's settings.
    const { key, billed, cost } = resume || plan(shot, p.models),
      m = FAL.models[key || ""] || retired(resume);
    recModel = m.id;
    // ref: the shot's motion reference, if it has one. composeMotion knows nothing about it (that
    // module stays film-layer only); it's folded in here, the one place that already decides which frames to send.
    const req = resume ? resume.req : { ...composeMotion(p, shot), ref: shot.reference?.asset || null };
    recPrompt = req.prompt;
    recParams = {
      duration: billed,
      resolution: shot.res || m.defaultRes || null,
      camera: shot.camera || null,
      cameraWording: shot.camera ? cameraToPrompt(shot.camera, m.cameraWordingStyle || "plain", shot.dur) : null,
      clipRefs: shot.clipRefs?.length ? shot.clipRefs : undefined,
      clipSheet: shot.clipSheet || undefined,
    };
    let vid;
    if (resume) {
      say("Picking up where it left off");
      vid = await fal.run({
        modelId: resume.modelId,
        resume: resume.sub,
        projectId,
        purpose: `clip shot ${shotId}`,
        onStatus: say,
      });
    } else {
      if (req.end && !m.endParam) throw new HttpError(409, `${m.label} can't take an end frame.`);
      if (req.mid && req.mid.length && !m.middleParam) throw new HttpError(409, `${m.label} can't take middle frames.`);
      if (req.ref && !m.motionRef) throw new HttpError(409, `${m.label} can't take a motion reference.`);
      if (req.refs && req.refs.length && !m.refsParam)
        throw new HttpError(409, `${m.label} can't take reference pictures.`);
      if (req.elements && req.elements.length && !m.elementsParam)
        throw new HttpError(409, `${m.label} can't take character/prop references.`);
      say("Uploading frames");
      const input = buildInput(m, req, billed, shot);
      const start = await needMedia(projectId, req.start, "The first frame");
      checkFrameSize("The first frame", start.buffer);
      input[m.startParam] = await fal.upload({ ...start, name: "start.png" });
      if (req.end) {
        const end = await needMedia(projectId, req.end, "The last frame");
        checkFrameSize("The last frame", end.buffer);
        input[m.endParam || ""] = await fal.upload({ ...end, name: "end.png" });
      }
      if (req.mid && req.mid.length) {
        const urls: string[] = [];
        for (let i = 0; i < req.mid.length; i++) {
          const mid = await needMedia(projectId, req.mid[i], `Middle frame ${i + 1}`);
          checkFrameSize(`Middle frame ${i + 1}`, mid.buffer);
          urls.push(await fal.upload({ ...mid, name: `mid${i}.png` }));
        }
        input[m.middleParam || ""] = urls;
      }
      if (req.ref)
        input[m.motionRef?.param || ""] = await fal.upload({
          ...(await needMedia(projectId, req.ref, "The motion reference")),
          name: "ref.mp4",
        });
      if (req.refs && req.refs.length) {
        const urls: string[] = [];
        for (let i = 0; i < req.refs.length; i++) {
          const r = await needMedia(projectId, req.refs[i].file, req.refs[i].label);
          urls.push(await fal.upload({ ...r, name: `ref${i}.png` }));
        }
        input[m.refsParam || ""] = urls;
      }
      if (req.elements && req.elements.length) {
        // fal's own shape for Kling 3 Pro's elements: one frontal image plus 1-3 reference images per
        // element. composeMotion already split each character/prop into its own front view and supporting angles
        // (clipSheetGroups); the two are the same file only when the character has no other views to draw on.
        const built: { frontal_image_url: string; reference_image_urls: string[] }[] = [];
        for (let i = 0; i < req.elements.length; i++) {
          const el = req.elements[i];
          const front = await needMedia(projectId, el.frontal.file, el.frontal.label);
          const frontUrl = await fal.upload({ ...front, name: `element${i}-front.png` });
          const refUrls: string[] = [];
          for (let j = 0; j < el.refs.length; j++) {
            const r = await needMedia(projectId, el.refs[j].file, el.refs[j].label);
            refUrls.push(await fal.upload({ ...r, name: `element${i}-ref${j}.png` }));
          }
          built.push({ frontal_image_url: frontUrl, reference_image_urls: refUrls });
        }
        input[m.elementsParam || ""] = built;
      }
      // Saved the moment fal accepts it, so a restart picks this clip back up instead of losing it.
      const onSubmit = (sub: FalSubmission) =>
        mutate(projectId, (q: Film) => {
          find(q, shotId).clip.pending = {
            sub,
            modelId: m.id,
            key: key || "",
            billed,
            cost,
            req,
            at: new Date().toISOString(),
          };
        });
      vid = await fal.run({ modelId: m.id, input, projectId, purpose: `clip shot ${shotId}`, onStatus: say, onSubmit });
    }
    const startPic = await needMedia(projectId, req.start, "The first frame");
    const endPic = req.end ? await needMedia(projectId, req.end, "The last frame") : null;
    const refPic = req.ref ? await needMedia(projectId, req.ref, "The motion reference") : null;
    const clipRefPics = req.refs?.length
      ? await Promise.all(req.refs.map(r => needMedia(projectId, r.file, r.label)))
      : [];
    const elementRefs = req.elements?.length ? req.elements.flatMap(g => [g.frontal, ...g.refs]) : [];
    const elementPics = elementRefs.length
      ? await Promise.all(elementRefs.map(r => needMedia(projectId, r.file, r.label)))
      : [];
    recRefs = [
      { role: "first frame", label: "The first frame", buffer: startPic.buffer },
      ...(endPic ? [{ role: "last frame", label: "The last frame", buffer: endPic.buffer }] : []),
      ...(refPic
        ? [{ role: "motion reference", label: "The motion reference (acted out)", buffer: refPic.buffer }]
        : []),
      ...clipRefPics.map((p, i) => ({
        role: "reference picture",
        label: req.refs![i].label,
        buffer: p.buffer,
      })),
      ...elementPics.map((p, i) => ({
        role: "character/prop reference",
        label: elementRefs[i].label,
        buffer: p.buffer,
      })),
    ];
    const media = vid.mock ? startPic : vid; // test mode reuses the frame as a stand-in
    const silent = m.stripsAudio && !vid.mock ? stripAudio(media.buffer) : null;
    const soundKept = m.stripsAudio && !vid.mock && !silent;
    const file = await saveAsset(projectId, "clips", `shot-${shotId}`, silent ? { ...media, buffer: silent } : media);
    const made = matteTake(p, shot, file);
    await mutate(projectId, (q: Film) => {
      const s = find(q, shotId);
      if (s.clip.file && s.clip.status !== "approved") noteOutcome(q, "clip", shotId, s.clip.file, "replaced");
      recordGeneration(q, {
        kind: "clip",
        itemId: shotId,
        mode: "new",
        prompt: req.prompt,
        provider: "fal",
        model: m.id,
        // The sent camera values and rendered wording: captured here, win or lose,
        // so a "camera wrong" outcome can be traced back to exactly what was asked for.
        params: recParams,
        refs: recRefs,
        tier: shot.tier,
        cost,
        note: `clip shot ${shotId} (${billed}s ${m.id})`,
        started,
        output: { file, buffer: media.buffer },
      });
      s.clip.takes.push({
        ...made,
        model: m.id,
        label: m.label,
        seconds: billed,
        cost,
        prompt: req.prompt,
        at: new Date().toISOString(),
      });
      s.clip.pending = null;
      s.clip.file = made.file;
      s.clip.status = "review";
      s.clip.motionUsed = s.motion || "";
      s.clip.rev++;
      s.clip.lastChange = `Take ${s.clip.takes.length} ready to watch`;
      s.clip.suggestion = "";
      s.clip.advice = "";
      s.clip.notice = soundKept
        ? "This take kept its sound because ffmpeg isn't available. Mute it in CapCut, or install ffmpeg (brew install ffmpeg)."
        : "";
    });
  } catch (e) {
    // Sent and maybe still finishing on fal: keep it pending, so Darkroom checks on it again rather than losing a paid clip.
    const keep = e instanceof ProviderError && e.stillRunning;
    await mutate(projectId, (q: Film) => {
      const s = find(q, shotId);
      s.clip.status = s.clip.file ? "review" : "empty";
      s.clip.error = keep
        ? "Still on fal. Darkroom checks on it every few minutes and adds it when it's ready."
        : errorText(e);
      if (!keep) s.clip.pending = null;
      // Only a call that is truly over (not one still running on fal, which resumePending will pick back up and
      // either finish or fail for good later) leaves a failed-generation row here.
      if (!keep)
        recordFailedGeneration(q, {
          kind: "clip",
          itemId: shotId,
          mode: "new",
          prompt: recPrompt,
          provider: "fal",
          model: recModel,
          params: recParams,
          refs: recRefs,
          tier: recTier,
          started,
          error: errorText(e),
          requestId: e instanceof ProviderError ? e.requestId : null,
        });
    });
    throw e;
  }
}

export async function action(
  projectId: string,
  shotId: ItemId,
  { action, file, reason }: { action: string; file?: string; reason?: string },
) {
  // Redoing the color swap reads the frame and the clip's original: on this Mac first.
  if (action === "rematte") {
    const s = find(await loadProject(projectId), shotId);
    const take = s.clip.takes.find(t => t.file === s.clip.file);
    await ensureLocal(projectId, [s.frame.file, take?.raw || take?.file]);
  }
  return mutate(projectId, (q: Film) => {
    const s = find(q, shotId);
    if (action === "approve") {
      // A still has no clip file to require: its "clip" is the key frame, held.
      if (s.tier !== "still" && !s.clip.file) throw new HttpError(409, "No clip to approve yet.");
      s.clip.status = "approved";
      // Approving says "this clip is right as it is": it now stands for the current motion prompt, so no
      // "Prompt changed" banner hangs over an approved clip until the motion text actually moves on from here.
      s.clip.motionUsed = s.motion || "";
      noteOutcome(q, "clip", shotId, s.clip.file, "approved");
    } else if (action === "keep") {
      // The ✕ on "Prompt changed" after approval: stays approved, just stands for the motion prompt as it is now.
      if (s.clip.status !== "approved") throw new HttpError(409, "This isn't approved yet.");
      s.clip.motionUsed = s.motion || "";
    } else if (action === "unapprove") {
      noteOutcome(q, "clip", shotId, s.clip.file, "unapproved");
      s.clip.status = s.clip.file ? "review" : "empty";
    } else if (action === "reject") {
      if (!s.clip.file) throw new HttpError(409, "No clip to reject yet.");
      s.clip.status = "review";
      applyReject(q, s.clip, s.clip.file, "clip", shotId, reason);
    } else if (action === "unreject") {
      undoReject(q, s.clip, "clip", shotId, "clip");
    } else if (action === "use") {
      if (!file || !s.clip.takes.some(t => t.file === file)) throw new HttpError(404, "No such take.");
      s.clip.file = file;
      s.clip.status = "review";
      s.clip.motionUsed = s.motion || "";
      noteOutcome(q, "clip", shotId, file, "take-chosen");
    } else if (action === "clear") {
      noteOutcome(q, "clip", shotId, s.clip.file, "cleared");
      s.clip.file = null;
      s.clip.status = "empty";
    } else if (action === "rematte") rematte(q, s);
    else if (action === "useSuggestion") {
      if (!s.clip.suggestion) throw new HttpError(409, "No suggested prompt.");
      s.motion = s.clip.suggestion;
      s.clip.suggestion = "";
      // His own action, outside the page's autosave: a real edit event, not a diff (plan-checks/edits.ts), and a
      // real conflict for a page's autosave (staleBase) since it changes the same field a page save would.
      s.editedAt = { ...s.editedAt, motion: new Date().toISOString() };
      bumpRevision(q);
    } else if (action === "makeStill") {
      s.tier = "still";
      s.clip.advice = "";
    } else throw new HttpError(400, `Unknown action "${action}".`);
    s.clip.rev++;
  });
}

// ---------- a shot's own last frame ----------
// The last frame is a full frame (kind "end", stored as shot.end), made and changed like any other picture in
// images.js. These actions are the Animate step's shortcuts to it: generate, upload, clear, use an earlier one.
export async function endFrame(
  projectId: string,
  shotId: ItemId,
  { action, image }: { action: string; image?: string },
) {
  if (action === "generate") return images.generate(projectId, "end", shotId, { mode: "new" });
  if (action === "upload") return images.upload(projectId, "end", shotId, image || "");
  if (action === "clear") return images.action(projectId, "end", shotId, { action: "clear" });
  if (action === "use") return images.action(projectId, "end", shotId, { action: "restore", file: image });
  throw new HttpError(400, `Unknown action "${action}".`);
}

// Crop a clip to the film's exact frame shape (the clip-card equivalent of Frames' Crop): ffmpeg crops and scales
// the whole clip, server-side; the box itself was already dragged in the browser (components/crop.ts). Saved as a
// new take, the same as a new generation - the old clip stays in the clip strip's Earlier versions.
export async function cropClip(
  projectId: string,
  shotId: ItemId,
  { from, box }: { from: string; box: { x: number; y: number; w: number; h: number } },
) {
  const p = await loadProject(projectId),
    s = find(p, shotId);
  if (!s.clip.file) throw new HttpError(409, "No clip to crop yet.");
  await ensureLocal(projectId, [from]);
  const target = sizeOf(p),
    src = assetPath(projectId, from),
    { dir, name } = path.parse(from),
    file = path.join(dir, `${name}-crop-${Date.now()}.mp4`),
    out = assetPath(projectId, file);
  if (!fs.existsSync(src) || !cropVideo(src, box, target, out))
    throw new HttpError(500, "Couldn't crop that clip. Check ffmpeg is installed.");
  fileAssetLater(projectId, file);
  return mutate(projectId, (q: Film) => {
    const s2 = find(q, shotId);
    s2.clip.takes.push({ file, label: "Cropped", at: new Date().toISOString() });
    s2.clip.file = file;
    s2.clip.status = "review";
    s2.clip.crop = { file, from, box };
    s2.clip.lastChange = "Cropped";
    s2.clip.rev++;
  });
}

const find = (p: Film, id: ItemId) => {
  const s = p.shots.find(x => String(x.id) === String(id));
  if (!s) throw new HttpError(404, "No such shot.");
  return s;
};
export const ready = () => fal.ready();
export { MOCK };
