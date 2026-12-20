// Darkroom server. Start with `npm start` (restarts itself when code changes) or `node server/index.js`.
import http from "node:http";
import { PORT, HOST, PHONE, PATHS, BUILD, MOCK, REAL_PROVIDER_VERIFY, GEMINI, PUBLISHING } from "./config.js";
import { createPage } from "./lib/page.js";
import { phoneKey, guard, lanAddresses } from "./lib/phone.js";
import { createRouter, sendJson, sendFile, readJson, HttpError } from "./lib/http.js";
import { register, withMeta } from "./routes.js";
import { receiveFinal } from "./services/final.js";
import { receiveMedia } from "./services/editor.js";
import { serveMcp } from "../mcp/http.js";
import { localCopy } from "./services/assets.js";
import { assetPath } from "./services/projects.js";
import { clearStaleWork } from "./services/projects.js";
import { exportFilePath } from "./services/exporter.js";
import { resumePending as resumeClips } from "./services/video.js";
import { sweep as sweepPosts, settleInterrupted } from "./services/publish.js";
import { refreshMetrics } from "./services/analytics.js";
import { ensureDir } from "./lib/fsx.js";
import { callsSettled, sendPendingCalls } from "./store/calls.js";
import { indexUnrecorded, retryUploads } from "./services/assets.js";
import { trimCache } from "./services/cache.js";
import { trimOldLogs } from "./services/logs-trim.js";
import { trimRenderChecks } from "./services/checks-trim.js";
import { listProjects } from "./services/projects.js";
import { snapshotIfDue } from "./services/snapshot.js";
import { errorStatus, errorText } from "./lib/errors.js";

const router = createRouter();
const KEY = PHONE ? phoneKey() : null;
register(router);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  const pathname = decodeURIComponent(url.pathname);
  if (KEY && !guard(req, res, url, KEY)) return;
  try {
    // Claude's film-setup tools (mcp/http.ts), for Claude Desktop through mcp/bridge.mjs.
    if (pathname === "/mcp") return await serveMcp(req, res);
    // The finished video from CapCut: streamed straight to disk (it can be hundreds of MB). Core doesn't receive
    // outside videos, so this exists only with publishing on; otherwise it falls through to the 404 below.
    const fin = /^\/api\/projects\/([^/]+)\/final$/.exec(pathname);
    if (fin && req.method === "POST" && PUBLISHING) {
      const pageBuild = req.headers["x-darkroom-build"];
      if (pageBuild && pageBuild !== BUILD)
        throw new HttpError(409, "Darkroom was updated. Refresh this page (Cmd+R).");
      return sendJson(res, 200, { project: withMeta(await receiveFinal(decodeURIComponent(fin[1]), req)) });
    }
    // Media for the Edit step: streamed straight to disk too.
    const up = /^\/api\/projects\/([^/]+)\/edit\/upload$/.exec(pathname);
    if (up && req.method === "POST") return sendJson(res, 200, await receiveMedia(decodeURIComponent(up[1]), req));
    if (pathname.startsWith("/api/")) {
      const m = router.match(req.method || "GET", pathname);
      if (!m)
        throw new HttpError(
          404,
          `No route for ${req.method} ${pathname}. If you just updated Darkroom, restart the server.`,
        );
      // A page left open from an older version must not save over newer data.
      const pageBuild = req.headers["x-darkroom-build"];
      if (req.method !== "GET" && pageBuild && pageBuild !== BUILD)
        throw new HttpError(409, "Darkroom was updated. Refresh this page (Cmd+R); your last change was not saved.");
      const body = req.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(req);
      return sendJson(res, 200, await m.handler(m.params, body));
    }
    // Project files: /projects/<id>/assets/<path>
    const a = /^\/projects\/([^/]+)\/assets\/(.+)$/.exec(pathname);
    if (a) {
      const file = await localCopy(a[1], a[2]).catch(() => assetPath(a[1], a[2])); // unknown: sendFile says 404
      return sendFile(res, file, req);
    }
    // The Export step's Download button: /projects/<id>/exports/<path>, core (no add-on needed).
    const ex = /^\/projects\/([^/]+)\/exports\/(.+)$/.exec(pathname);
    if (ex) {
      const file = exportFilePath(ex[1], ex[2]);
      if (!file) return sendJson(res, 400, { error: "Bad path." });
      return sendFile(res, file, req);
    }
    // The page and its modules.
    return page(req, res, pathname);
  } catch (e) {
    const status = errorStatus(e) || 500;
    if (status >= 500) console.error(e);
    return sendJson(res, status, { error: errorText(e) });
  }
});
server.requestTimeout = 0; // image generation can take a while
const page = await createPage(server);

await clearStaleWork().catch(e => console.error("Could not reset unfinished work:", errorText(e)));
resumeClips().catch(e => console.error("Could not pick up clips still on fal:", errorText(e)));
// And every few minutes: a clip Darkroom lost contact with stays pending (video.ts) and is picked up here when fal has it.
setInterval(
  () => resumeClips().catch(e => console.error("Could not pick up clips still on fal:", errorText(e))),
  3 * 60 * 1000,
);
if (PUBLISHING) {
  settleInterrupted().catch(e => console.error("Could not settle posts cut off by a restart:", errorText(e)));
  // Scheduled posts finish on Buffer's side; check on them every few minutes so they're recorded and their
  // hosted copy is removed, whether or not the page is open.
  setInterval(() => sweepPosts().catch(e => console.error("Post check failed:", errorText(e))), 3 * 60 * 1000);
  // Post stats: checked hourly; each post is only re-fetched when its numbers are 6 hours old.
  setInterval(() => refreshMetrics().catch(e => console.error("Stats check failed:", errorText(e))), 60 * 60 * 1000);
  setTimeout(() => refreshMetrics().catch(() => {}), 30 * 1000);
}

// Call logs set aside last time (R2 or the database was out of reach) go now.
sendPendingCalls()
  .then(r => r.sent && console.log(`Sent ${r.sent} call logs kept from last time.`))
  .catch(e => console.error("Could not send kept call logs:", errorText(e)));
// Media goes to R2 first (services/assets.ts): a file whose upload didn't go through is sent again every few minutes,
// and any file in a film's folder that was never recorded (a crash, a new way in) is caught at start and hourly.
const UPLOAD_RETRY_MS = 5 * 60 * 1000;
setInterval(() => retryUploads().catch(e => console.error("Upload retry failed:", errorText(e))), UPLOAD_RETRY_MS);
const sweepFiles = async () => {
  const found = await indexUnrecorded((await listProjects()).map(f => f.id));
  if (found) console.log(`Recorded ${found} film files that weren't yet.`);
  await retryUploads();
};
setTimeout(() => sweepFiles().catch(e => console.error("File sweep failed:", errorText(e))), 20 * 1000);
setInterval(() => sweepFiles().catch(e => console.error("File sweep failed:", errorText(e))), 60 * 60 * 1000);
// The Mac's media cache: checked hourly; only reports what it would remove until DARKROOM_CACHE_TRIM=on.
setInterval(
  () =>
    trimCache()
      .then(r => r.files.length && console.log(r.why))
      .catch(e => console.error("Cache check failed:", errorText(e))),
  60 * 60 * 1000,
);
// Old per-call log files (projects/<film>/logs/, logs/): checked daily; only reports what it would remove, and never
// touches a file npm run logs:import hasn't verified against the database, until DARKROOM_LOGS_TRIM=on.
const LOGS_TRIM_MS = 24 * 60 * 60 * 1000;
setInterval(
  () =>
    trimOldLogs()
      .then(r => r.files.length && console.log(r.why))
      .catch(e => console.error("Old-logs check failed:", errorText(e))),
  LOGS_TRIM_MS,
);
setTimeout(
  () =>
    trimOldLogs()
      .then(r => r.files.length && console.log(r.why))
      .catch(e => console.error("Old-logs check failed:", errorText(e))),
  90 * 1000,
);
// Claude's render-check scratch files (render_clip's output; render_frame/render_frames clean up their own):
// checked hourly, only reports what it would remove until DARKROOM_CHECKS_TRIM=on.
setInterval(
  () =>
    trimRenderChecks()
      .then(r => r.files.length && console.log(r.why))
      .catch(e => console.error("Render-check sweep failed:", errorText(e))),
  60 * 60 * 1000,
);
// The nightly snapshot of every table to R2 (services/snapshot.ts): checked hourly, taken once a day. Real Darkroom only.
if (!MOCK) {
  const snapshot = () => snapshotIfDue().catch(e => console.error("Snapshot failed:", errorText(e)));
  setInterval(snapshot, 60 * 60 * 1000);
  setTimeout(snapshot, 60 * 1000);
}
// A restart (npm start restarts on code changes) or Ctrl+C: finish writing queued call logs first, briefly.
const LOG_FLUSH_MS = 5000;
for (const sig of ["SIGTERM", "SIGINT"] as const)
  process.once(sig, () => {
    void Promise.race([callsSettled(), new Promise(r => setTimeout(r, LOG_FLUSH_MS))]).then(() => process.exit(0));
  });

if (PUBLISHING) ensureDir(PATHS.readyToPost); // so it exists to pick as CapCut's export location

server.listen(PORT, HOST, () => {
  console.log(`Darkroom ${BUILD} running at http://localhost:${PORT}`);
  if (PHONE) {
    const ips = lanAddresses();
    console.log(
      ips.length
        ? `On your phone (same Wi-Fi), open:\n${ips.map(ip => `  http://${ip}:${PORT}/?key=${KEY}`).join("\n")}\nKeep this link private: it opens Darkroom with your API keys.`
        : "Phone mode is on, but this Mac isn't on a network.",
    );
  }
  if (MOCK) console.log("Test mode: nothing is sent to Gemini or fal and nothing is spent.");
  else if (!GEMINI.key) console.log("No GEMINI_API_KEY in .env yet.");
  if (MOCK && REAL_PROVIDER_VERIFY)
    console.log("DARKROOM_REAL_PROVIDER_VERIFY=1: ElevenLabs calls are real and spend money, even in test mode.");
});
