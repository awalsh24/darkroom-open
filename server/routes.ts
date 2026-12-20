// Every HTTP endpoint, grouped by what it touches. Handlers stay thin: they call services.
import { waitingCount } from "./services/assets.js";
import { lastTrim } from "./services/cache.js";
import { lastLogsTrim } from "./services/logs-trim.js";
import type { Film, ItemId, Kind, RefFile, Shot } from "../shared/types.js";
import { BUILD, GEMINI, FAL, MOCK, RATES, PATHS, PORT, PHONE, PUBLISHING, DATA_COLLECTION } from "./config.js";
import path from "node:path";
import { HttpError, type Router } from "./lib/http.js";
import * as schema from "./schemas.js";
import { parseDataUrl } from "./lib/fsx.js";
import { lanAddresses, phoneKey } from "./lib/phone.js";
import * as projects from "./services/projects.js";
import * as images from "./services/images.js";
import * as moves from "./services/moves.js";
import * as views from "./services/views.js";
import * as video from "./services/video.js";
import * as capture from "./services/capture.js";
import * as plans from "./services/plans.js";
import { exportProject, exportAnimatic, hasFfmpeg } from "./services/exporter.js";
import * as editor from "./services/editor.js";
import type { Timeline } from "../shared/edit.js";
import * as publish from "./services/publish.js";
import { refPlan, type ComposeItem, type ComposeKind } from "./prompts/compose.js";
import { template } from "./prompts/templates.js";
import { readyList, useReady } from "./services/final.js";
import * as analytics from "./services/analytics.js";
import { saveAsset } from "./services/assets.js";
import { castOf, MAIN } from "../shared/cast.js";
import { hasMidFrames, isMidKind } from "../shared/clips.js";
import { insertEvents } from "./store/events.js";
import { makingStats } from "./store/making.js";
import * as gemini from "./providers/gemini.js";
import * as fal from "./providers/fal.js";
import { cameraToPrompt } from "./prompts/camera-wording.js";

// Pictures made or changed in place.
function pictureKind(kind: string): Kind {
  if (kind === "loc" || kind === "kf" || kind === "end" || isMidKind(kind)) return kind as Kind;
  throw new HttpError(400, `There is no picture kind called "${kind}".`);
}

function appRoutes(r: Router) {
  r.get("/api/health", () => ({
    build: BUILD,
    mock: MOCK,
    gemini: gemini.ready(),
    fal: fal.ready(),
    publishing: PUBLISHING,
    dataCollection: DATA_COLLECTION,
    ...(PUBLISHING ? { posting: publish.ready(), postingSetup: publish.setup() } : {}),
    ffmpeg: hasFfmpeg(),
    // Media lives in R2; this Mac keeps a cache (services/assets.ts, services/cache.ts).
    storage: {
      waitingForR2: waitingCount(),
      cacheTrim: lastTrim()?.why ?? null,
      logsTrim: lastLogsTrim()?.why ?? null,
    },
    folders: { projects: PATHS.projects, readyToPost: PATHS.readyToPost, root: PATHS.root },
    // The standard recipe every character sheet is drawn to, shown read-only next to the style bible so it can be
    // copied on its own; {{who}} (the character's own words) is left blank, since no one character owns this copy.
    sheetPromptTemplate: template("image/sheet.md", {}),
    models: {
      image: GEMINI.imageModel,
      text: GEMINI.textModel,
      ...Object.fromEntries(Object.entries(FAL.models).map(([k, m]) => [k, m.label])),
    },
    rates: { image: RATES.image, ...Object.fromEntries(Object.entries(FAL.models).map(([k, m]) => [k, m.perSecond])) },
    clipModels: Object.fromEntries(
      Object.entries(FAL.models).map(([k, m]) => [
        k,
        {
          label: m.label,
          perSecond: m.perSecond,
          durations: m.durations,
          resolutions: m.resolutions,
          defaultRes: m.defaultRes,
          hint: m.hint,
          cameraFixed: !!m.cameraFixedParam,
          // Which form the camera field reaches this model in (config.ts's own cameraControl), and where it lands
          // among the other lines sent (styleFirst): so the page can show the merged camera+motion box only where a
          // camera line means something, and say correctly what each model actually receives.
          cameraControl: m.cameraControl,
          styleFirst: m.styleFirst,
          takesAvoidList: !!m.negativeParam,
          takesLastFrame: !!m.endParam,
          takesMotionRef: !!m.motionRef,
        },
      ]),
    ),
  }));
}

// The page's product events. Never in the way: a failed write is logged here and the page is told plainly.
function eventRoutes(r: Router) {
  r.post("/api/events", schema.Events, async (_, b) => {
    try {
      await insertEvents(b.events, MOCK);
      return { ok: true };
    } catch (e) {
      console.error("Couldn't store product events:", e);
      return { ok: false };
    }
  });
}

function filmRoutes(r: Router) {
  r.get("/api/projects", async () => ({ projects: await projects.listProjects() }));
  r.post("/api/projects", schema.NewFilm, (_, b) =>
    projects.createProject(b.title, { carryFrom: b.carryFrom || null }),
  );
  // A new plan.json never lands on its own: the page shows it (meta.plan) and a person clicks Load.
  r.get("/api/projects/:id", async ({ id }) => ({ project: withMeta(await projects.loadProject(id)) }));
  r.get("/api/projects/:id/plan-status", ({ id }) => plans.planStatus(id));
  r.put("/api/projects/:id", schema.PageSave, async ({ id }, b) => ({
    project: withMeta(await projects.saveFromPage(id, b)),
  }));
  r.post("/api/projects/:id/copy-look", schema.CopyLook, async ({ id }, b) => ({
    project: withMeta(await projects.copyLookFrom(id, b.from)),
  }));
  // Films page: rename any film, open or not.
  r.post("/api/projects/:id/rename", schema.Rename, async ({ id }, b) => ({
    project: withMeta(await projects.mutate(id, p => void (p.title = b.title))),
  }));
  r.post("/api/projects/:id/drop-carried", async ({ id }) => ({ project: withMeta(await projects.dropCarried(id)) }));
  r.post("/api/projects/:id/plan/apply", schema.PlanApply, async ({ id }, b) => {
    await plans.applyPlanIfNew(id, { replace: !!b.replace });
    return { project: withMeta(await projects.loadProject(id)) };
  });
}

function inputRoutes(r: Router) {
  r.post("/api/projects/:id/source", schema.Pdf, async ({ id }, b) => ({
    project: withMeta(await images.setSource(id, b.pdf)),
  }));
  // b.char: which character (the lead when absent, or a cast id).
  r.post("/api/projects/:id/character", schema.CharacterPicture, async ({ id }, b) => ({
    project: withMeta(await images.setCharacterSheet(id, b.image, b.char)),
  }));
  r.post("/api/projects/:id/character/refs", schema.CharacterPicture, async ({ id }, b) => ({
    project: withMeta(await images.addSheetRef(id, b.image, b.char)),
  }));
  // note: a small fix to the sheet as it is.
  r.post("/api/projects/:id/character/generate", schema.SheetGenerate, async ({ id }, b) => ({
    project: withMeta(await images.generateSheet(id, "sheet", b.char || MAIN, b.note)),
  }));
  r.post("/api/projects/:id/character/remove", schema.CharacterId, async ({ id }, b) => ({
    project: withMeta(await images.removeCharacterSheet(id, b.char)),
  }));
  r.post("/api/projects/:id/props/:prop/sheet/generate", schema.SheetGenerate, async ({ id, prop }, b) => ({
    project: withMeta(await images.generateSheet(id, "prop", prop, b.note)),
  }));
  r.post("/api/projects/:id/character/use", schema.CharacterFile, async ({ id }, b) => ({
    project: withMeta(await images.useCharacterSheet(id, b.file, b.char)),
  }));
  r.post("/api/projects/:id/props/:prop/sheet/use", schema.SheetFile, async ({ id, prop }, b) => ({
    project: withMeta(await images.usePropSheet(id, prop, b.file)),
  }));
  r.post("/api/projects/:id/props/:prop/sheet", schema.Picture, async ({ id, prop }, b) => ({
    project: withMeta(await images.setPropSheet(id, prop, b.image)),
  }));
  r.post("/api/projects/:id/props/:prop/refs", schema.Picture, async ({ id, prop }, b) => ({
    project: withMeta(await images.addPropSheetRef(id, prop, b.image)),
  }));
  // Reject, its reason and Undo reject on a sheet. kind: "sheet" (a character's, by id) or "prop".
  r.post("/api/projects/:id/sheets/:kind/:item/action", schema.SheetAction, async ({ id, kind, item }, b) => ({
    project: withMeta(await images.sheetAction(id, schema.SheetKind.parse(kind), item, b)),
  }));
  r.post("/api/projects/:id/props/:prop/sheet/remove", async ({ id, prop }) => ({
    project: withMeta(await images.removePropSheet(id, prop)),
  }));
  r.post("/api/projects/:id/song", schema.Song, async ({ id }, b) => {
    const media = parseDataUrl(b.audio);
    if (!media || !media.mime.startsWith("audio/")) throw new HttpError(400, "That file is not audio.");
    const file = await saveAsset(id, "audio", "song", media);
    return {
      project: withMeta(
        await projects.mutate(id, (p: Film) => {
          p.song = { file, name: b.name || "song", dur: Number(b.dur) || 0, bpm: (p.song && p.song.bpm) || 92 };
        }),
      ),
    };
  });
  r.post("/api/projects/:id/style-ref", schema.StyleRef, async ({ id }, b) => ({
    project: withMeta(await images.setStyleRef(id, b.kind ? pictureKind(b.kind) : null, b.itemId)),
  }));
  r.post("/api/projects/:id/shots/:shot/refs", schema.Picture, async ({ id, shot }, b) => ({
    project: withMeta(await images.addShotRef(id, shot, b.image)),
  }));
  r.post("/api/projects/:id/locations/:loc/sheet-refs", schema.Picture, async ({ id, loc }, b) => ({
    project: withMeta(await images.addLocationSheetRef(id, loc, b.image)),
  }));
}

// Views of a character or a location. owner: "char" (by id, "main" for the lead) or "loc".
function viewRoutes(r: Router) {
  const base = "/api/projects/:id/views/:owner/:item";
  const own = (o: string) => schema.ViewOwner.parse(o);
  r.post(`${base}/add`, schema.ViewAdd, async ({ id, owner, item }, b) => ({
    project: withMeta(await views.addView(id, own(owner), item, b.view)),
  }));
  r.post(`${base}/upload`, schema.ViewUpload, async ({ id, owner, item }, b) => ({
    project: withMeta(await views.uploadView(id, own(owner), item, b.image, b.view)),
  }));
  r.post(`${base}/:view/choose`, schema.SheetFile, async ({ id, owner, item, view }, b) => ({
    project: withMeta(await views.chooseView(id, own(owner), item, view, b.file)),
  }));
  r.post(`${base}/:view/use`, schema.SheetFile, async ({ id, owner, item, view }, b) => ({
    project: withMeta(await views.useViewVersion(id, own(owner), item, view, b.file)),
  }));
  r.post(`${base}/:view/remove`, async ({ id, owner, item, view }) => ({
    project: withMeta(await views.removeView(id, own(owner), item, view)),
  }));
  r.post(`${base}/:view/generate`, schema.Copied, async ({ id, owner, item, view }, b) => ({
    project: withMeta(await views.generateView(id, own(owner), item, view, b.note || "")),
  }));
  r.get(`${base}/:view/prompt`, ({ id, owner, item, view }, b) =>
    views.previewView(id, own(owner), item, view, b.note || ""),
  );
  r.post(`${base}/:view/copied`, schema.Copied, async ({ id, owner, item, view }, b) => {
    await views.recordViewCopy(id, own(owner), item, view, b.note || "");
    return { ok: true };
  });
}

function pictureRoutes(r: Router) {
  r.get("/api/projects/:id/frames/:kind/:item/prompt", ({ id, kind, item }, b) =>
    images.preview(id, schema.FrameKind.parse(kind), item, b.note ? { mode: "edit", note: b.note } : {}),
  );
  // After the page has put the prompt on his clipboard (the GET above only reads): opens an outside generation.
  r.post("/api/projects/:id/frames/:kind/:item/copied", schema.Copied, async ({ id, kind, item }, b) => {
    await images.recordCopy(id, schema.FrameKind.parse(kind), item, b.note ? { mode: "edit", note: b.note } : {});
    return { ok: true };
  });
  r.post("/api/projects/:id/frames/:kind/:item/generate", schema.Generate, async ({ id, kind, item }, b) => ({
    project: withMeta(await images.generate(id, pictureKind(kind), item, b)),
  }));
  r.post("/api/projects/:id/frames/:kind/:item/upload", schema.Upload, async ({ id, kind, item }, b) => ({
    project: withMeta(
      await images.upload(
        id,
        pictureKind(kind),
        item,
        b.image,
        b.label === "Cropped" ? "Cropped" : "Uploaded",
        b.label === "Cropped" ? b.crop : null,
      ),
    ),
  }));
  r.post("/api/projects/:id/frames/:kind/:item/action", schema.FrameAction, async ({ id, kind, item }, b) => ({
    project: withMeta(await images.action(id, pictureKind(kind), item, b)),
  }));
  // Click a thing (or type a word) to find it — cheap, no lock, so the overlay can run it on every click.
  r.post("/api/projects/:id/frames/:kind/:item/segment", schema.MoveSegment, ({ id, kind, item }, b) =>
    moves.previewSegment(id, pictureKind(kind), item, b),
  );
  // Move it to where it was dragged: erase, place, optional "Match light", save as a new Version.
  r.post("/api/projects/:id/frames/:kind/:item/move", schema.Move, async ({ id, kind, item }, b) => ({
    project: withMeta(await moves.move(id, pictureKind(kind), item, b)),
  }));
  // Insert a new, empty middle frame into a shot's chain at position `at`; link toggles and the "about
  // Ns" hint are plain shot fields the page already saves (chainLinked, at), not a dedicated route.
  r.post("/api/projects/:id/shots/:shot/mid", schema.AddMidFrame, async ({ id, shot }, b) => ({
    project: withMeta(await projects.addMidFrame(id, shot, b.at)),
  }));
  // A real delete for one middle frame: the array entry and its pictures go, unlike the chain-link's
  // unlink, which only skips it for Animate and keeps everything.
  r.post("/api/projects/:id/shots/:shot/mid/:index/delete", async ({ id, shot, index }) => ({
    project: withMeta(await projects.deleteMidFrame(id, shot, Number(index))),
  }));
  // A real delete for a shot's own last frame: it can't be undone by linking it back in, unlike unlinking it.
  r.post("/api/projects/:id/shots/:shot/end/delete", async ({ id, shot }) => ({
    project: withMeta(await projects.deleteEndFrame(id, shot)),
  }));
  // A full copy of a shot right after it, picture included - trusted here for the same reason mid/end's own routes
  // are: a page save can't carry a new shot's file-backed fields.
  r.post("/api/projects/:id/shots/:shot/duplicate", async ({ id, shot }) => ({
    project: withMeta(await projects.duplicateShot(id, shot)),
  }));
  // A real delete, keeping the shot in Recently Deleted; a page save's own filtering of p.shots never did this, so
  // "no undo" was really "nothing kept it to undo from."
  r.post("/api/projects/:id/shots/:shot/delete", async ({ id, shot }) => ({
    project: withMeta(await projects.deleteShotForReal(id, shot)),
  }));
  r.post("/api/projects/:id/shots/:shot/restore", async ({ id, shot }) => ({
    project: withMeta(await projects.restoreShot(id, shot)),
  }));
  // The chain-link between two adjacent shots in the strip: the later one's already-built frame becomes the
  // earlier one's last frame - a reassignment, not a copy, so this needs its own route too (same reason as above).
  r.post("/api/projects/:id/shots/:shot/use-following-as-end", schema.UseFollowingAsEnd, async ({ id, shot }, b) => ({
    project: withMeta(await projects.useFollowingFrameAsLastFrame(id, shot, b.following)),
  }));
}

function clipRoutes(r: Router) {
  r.post("/api/projects/:id/clips/:shot/generate", ({ id, shot }) => video.start(id, shot));
  r.post("/api/projects/:id/clips/:shot/action", schema.ClipAction, async ({ id, shot }, b) => ({
    project: withMeta(await video.action(id, shot, b)),
  }));
  r.post("/api/projects/:id/clips/:shot/end-frame", schema.EndFrame, async ({ id, shot }, b) => ({
    project: withMeta(await video.endFrame(id, shot, b)),
  }));
  r.post("/api/projects/:id/clips/:shot/crop", schema.ClipCrop, async ({ id, shot }, b) => ({
    project: withMeta(await video.cropClip(id, shot, b)),
  }));
  r.get("/api/projects/:id/jobs", ({ id }) => ({ jobs: video.listJobs(id) }));
}

// "Act it out": a shot's motion reference — attach (laptop, phone or an uploaded file), trim, remove.
function referenceRoutes(r: Router) {
  r.post("/api/projects/:id/shots/:shot/reference", schema.Reference, async ({ id, shot }, b) => {
    if (b.source === "phone") {
      const scope = capture.tokenShot(b.token || "");
      if (!scope || scope.film !== id || String(scope.shot) !== String(shot))
        throw new HttpError(401, "This capture link has expired or was already used. Open the QR code again.");
      capture.consumeToken(b.token || ""); // burned now, even if the upload below fails
    }
    const media = parseDataUrl(b.video);
    if (!media) throw new HttpError(400, "That isn't a file.");
    return { project: withMeta(await capture.receiveUpload(id, shot, media, b.source)) };
  });
  r.post("/api/projects/:id/shots/:shot/reference/trim", schema.ReferenceTrim, async ({ id, shot }, b) => ({
    project: withMeta(await capture.setTrim(id, shot, b.trimStart, b.trimEnd)),
  }));
  r.post("/api/projects/:id/shots/:shot/reference/remove", async ({ id, shot }) => ({
    project: withMeta(await capture.remove(id, shot)),
  }));
  // The Mac-side "Use phone" button: a fresh link scoped to this one shot, for the QR code.
  r.get("/api/projects/:id/shots/:shot/capture-link", ({ id, shot }) => {
    if (!PHONE) throw new HttpError(409, "Start Darkroom with `npm run phone` first, then try again.");
    const ips = lanAddresses();
    if (!ips.length) throw new HttpError(409, "This Mac isn't on a Wi-Fi network.");
    const { token, expiresInMs } = capture.issueToken(id, shot);
    return { url: `http://${ips[0]}:${PORT}/?key=${phoneKey()}&capture=${token}`, expiresInMs };
  });
  // The phone's capture page (a client-side view, web/js): which shot a link is for, before anything uploads.
  r.get("/api/capture/:token", ({ token }) => {
    const scope = capture.tokenShot(token);
    if (!scope) throw new HttpError(404, "This capture link has expired or was already used.");
    return scope;
  });
}

function exportRoutes(r: Router) {
  r.post("/api/projects/:id/export", ({ id }) => exportProject(id));
  // The animatic file sits flat in projects/<id>/exports/, so its basename alone, under the static route
  // index.ts serves exports from, is enough for the Export step's Download button.
  r.post("/api/projects/:id/animatic", async ({ id }) => {
    const result = await exportAnimatic(id);
    return { ...result, url: `/projects/${id}/exports/${path.basename(result.file)}` };
  });
}

// The Edit step: the timeline, voiceover and the render. Media uploads arrive as raw bytes on
// POST /api/projects/:id/edit/upload (see index.ts).
function editRoutes(r: Router) {
  r.get("/api/projects/:id/edit", ({ id }) => editor.getEdit(id));
  r.put("/api/projects/:id/edit", schema.EditSave, ({ id }, b) =>
    editor.saveTimeline(id, b.timeline as unknown as Timeline, b.label),
  );
  r.post("/api/projects/:id/edit/reset", ({ id }) => editor.reset(id));
  // Short-polled while the Edit page is open, and the history panel's "Show all": the rev and the
  // last `limit` history entries, without the heavy timeline/library a full GET carries.
  r.get("/api/projects/:id/edit/status", ({ id }, b) => editor.editStatus(id, Number(b.limit) || 10));
  // Undo/Redo fetch one past entry's content by id (from /edit/status's own list) before saving it back as the
  // current timeline, through the normal PUT above — there's no separate write path for this.
  r.get("/api/projects/:id/edit/history/:hid", ({ id, hid }) => editor.historyEntry(id, Number(hid)));
  r.get("/api/projects/:id/edit/voices", (_, b) => editor.voices(String(b.search || "")));
  r.post("/api/projects/:id/edit/voices", schema.EditSetVoice, ({ id }, b) => editor.setVoice(id, b.char, b.voice));
  // The character's own voice: the real route going forward; the one above stays working as a
  // compatibility shim over the same setVoice, so the existing Edit page keeps compiling unmodified.
  r.post("/api/projects/:id/cast/:charId/voice", schema.CastSetVoice, ({ id, charId }, b) =>
    editor.setVoice(id, charId, b),
  );
  r.post("/api/projects/:id/edit/voice", schema.EditVoice, ({ id }, b) => editor.makeVoice(id, b));
  r.post("/api/projects/:id/edit/sfx", schema.EditSfx, ({ id }, b) => editor.addSfx(id, b));
  r.post("/api/projects/:id/edit/foley", schema.EditFoley, ({ id }, b) =>
    editor.addFoley(id, b.clipId, { materialHint: b.materialHint, numSamples: b.numSamples, model: b.model }),
  );
  r.post("/api/projects/:id/edit/items/:itemId/status", schema.EditItemStatus, ({ id, itemId }, b) =>
    editor.setSoundStatus(id, { itemId, ...b, by: "human" }),
  );
  r.post("/api/projects/:id/edit/transcribe", schema.EditTranscribe, ({ id }, b) => editor.transcribeCaptions(id, b));
  r.post("/api/projects/:id/edit/render", schema.EditRender, ({ id }, b) => editor.startRender(id, b));
  // Polled several times a second while exporting: only the progress (the page reloads the film when it's done).
  r.get("/api/projects/:id/edit/render", ({ id }) => ({ render: editor.renderStatus(id) }));
}

// Every film, across the Films tab: core (every film needs to show up there), unlike the posting/making routes below.
function filmsRoute(r: Router) {
  r.get("/api/films", () => analytics.films());
}

function postRoutes(r: Router) {
  // The final video itself arrives on POST /api/projects/:id/final as raw bytes (see index.js).
  r.get("/api/posting/accounts", () => publish.accounts());
}

function publishingRoutes(r: Router) {
  r.get("/api/schedule", () => analytics.schedule());
  r.get("/api/analytics", () => analytics.analytics());
  r.post("/api/analytics/refresh", async () => ({
    ...(await analytics.refreshMetrics({ force: true })),
    ...(await analytics.analytics()),
  }));
  r.get("/api/ready-to-post", () => readyList());
  r.post("/api/projects/:id/final/from-ready", schema.ReadyName, async ({ id }, b) => ({
    project: withMeta(await useReady(id, b.name)),
  }));
  r.post("/api/projects/:id/captions/draft", async ({ id }) => ({
    project: withMeta(await publish.draftCaptions(id)),
  }));
  r.post("/api/projects/:id/publish", schema.Publish, async ({ id }, b) => ({
    project: withMeta(await publish.start(id, b)),
  }));
  r.post("/api/projects/:id/publish/:post/refresh", async ({ id, post }) => ({
    project: withMeta(await publish.refresh(id, post)),
  }));
  r.post("/api/projects/:id/publish/:post/retry", schema.RetryPlatform, async ({ id, post }, b) => ({
    project: withMeta(await publish.retryPlatform(id, post, b.platform)),
  }));
  r.post("/api/projects/:id/publish/:post/forget", async ({ id, post }) => ({
    project: withMeta(
      await projects.mutate(id, (p: Film) => {
        const x = (p.posts || []).find(y => y.id === post);
        if (x && x.status === "posting") {
          x.status = "unknown";
        }
      }),
    ),
  }));
}

function dataCollectionRoutes(r: Router) {
  // Making stats: one film or all, over the last `days` (none: all time). Test mode shows its own rows.
  r.get("/api/making", (_, q) =>
    makingStats({ film: q.film || null, days: Number(q.days) > 0 ? Number(q.days) : null, includeMock: MOCK }),
  );
}

export function register(r: Router) {
  appRoutes(r);
  eventRoutes(r);
  filmRoutes(r);
  inputRoutes(r);
  viewRoutes(r);
  pictureRoutes(r);
  clipRoutes(r);
  referenceRoutes(r);
  exportRoutes(r);
  editRoutes(r);
  filmsRoute(r);
  if (PUBLISHING) {
    postRoutes(r);
    publishingRoutes(r);
  }
  if (DATA_COLLECTION) dataCollectionRoutes(r);
}

// Add derived numbers the page needs but should not store: cost per clip and estimates.
export function withMeta(p: Film) {
  return {
    ...p,
    meta: {
      clipPlans: Object.fromEntries(
        p.shots.map((s: Shot) => {
          const x = video.plan(s, p.models),
            m = x.key ? FAL.models[x.key] : null;
          return [
            s.id,
            {
              key: x.key,
              // "Kling 4 (middle frame)" in place of the tier's own label when a middle frame overrides the model,
              // so the shot card's cost line explains why it switched.
              model: x.model ? `${x.model.label}${hasMidFrames(s) ? " (middle frame)" : ""}` : "",
              billed: x.billed,
              cost: x.cost,
              // The shot card's one editable line (styled per route): the rendered
              // wording for this shot's camera field, "Locked off." when there is none.
              cameraWording: cameraToPrompt(s.camera, m?.cameraWordingStyle || "plain", s.dur),
            },
          ];
        }),
      ),
      estimate: video.estimate(p),
      refsNow: refsNow(p),
      plan: (() => {
        try {
          return plans.planStatusOf(p);
        } catch {
          return { ready: null };
        }
      })(),
    },
  };
}

// The reference pictures each card's next generation would send, so a card can say when they changed.
function refsNow(p: Film) {
  const out: Record<string, RefFile[]> = {};
  const put = (kind: ComposeKind, item: ComposeItem & { id?: ItemId }) => {
    try {
      out[`${kind}:${item.id}`] = refPlan(p, kind, item).flatMap(r =>
        r.file ? [{ file: r.file, label: r.label }] : [],
      );
    } catch {
      /* an incomplete item has no plan yet */
    }
  };
  p.locations.forEach(l => put("loc", l));
  castOf(p).forEach(c => put("sheet", c)); // sheets too, keyed by the character's id ("main" for the lead)
  (p.props || []).forEach(x => put("prop", x));
  p.shots.forEach((s: Shot) => {
    put("kf", s);
    if (s.endFrame === "own" && s.frame.file) put("end", s);
    s.mid.forEach((f, i) => {
      if (f.file) put(`mid${i}` as ComposeKind, s);
    });
  });
  return out;
}
