// Every generated or uploaded file is saved once under assets/ and never overwritten.
// Names use the shot's stable id (not its position), so reordering shots never breaks history.
//
// R2 first: a new file is recorded in the assets table and uploaded to R2 (by hash) before its save returns;
// the copy on this Mac is a cache. If R2 can't be reached the save still succeeds, the file waits (in_r2 false) and
// retryUploads sends it later; health counts what's waiting. A file missing from the cache is fetched back from R2:
// localCopy for one file, ensureLocal before work that reads many (exports, renders, ffmpeg).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HttpError } from "../lib/http.js";
import type { Media } from "../lib/types.js";
import { assetPath, assetsDir } from "./projects.js";
import { ensureDir, extFor, mimeFor, parseDataUrl, slug } from "../lib/fsx.js";
import * as r2 from "../providers/r2.js";
import { ProviderError } from "../lib/retry.js";
import {
  assetPaths,
  countWaiting,
  getAsset,
  markInR2,
  recordAsset,
  touchAssets,
  waitingForR2,
} from "../store/assets.js";

const sha256Of = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest("hex");

// A file just written under the film's assets/: record it, then send it to R2. Never throws for R2's sake.
// Read as a stream, so a final video of several gigabytes is never held in memory.
export async function fileAsset(projectId: string, rel: string) {
  const file = assetPath(projectId, rel);
  const { sha256, bytes } = await r2.hashFile(file);
  await recordAsset({
    film: projectId,
    path: rel,
    sha256,
    bytes,
    mime: mimeFor(rel),
    created_at: new Date().toISOString(),
  });
  await sendToR2(projectId, rel, sha256, bytes);
}

// For tests only: make the next uploads fail, to stand in for R2 being out of reach.
export const testHooks: { failUploads?: boolean } = {};

async function sendToR2(projectId: string, rel: string, sha256: string, bytes: number) {
  try {
    if (testHooks.failUploads) throw new Error("R2 unreachable (test)");
    // The same bytes may be there already (another film, an earlier version, the offsite backup): no need to send.
    if ((await r2.head(r2.blobKey(sha256))) !== bytes)
      await r2.putFile(r2.blobKey(sha256), assetPath(projectId, rel), sha256, bytes, mimeFor(rel));
    await markInR2(projectId, rel, sha256);
  } catch (e) {
    console.error(`Couldn't send ${projectId}/${rel} to R2 yet (${e instanceof Error ? e.message : e}); will retry.`);
  }
}

// How many files are waiting for R2, as of the last retry (health shows it without asking the database each time).
let waiting: number | null = null;
export const waitingCount = () => waiting;

// Files whose upload didn't go through: sent now (the server calls this every few minutes).
export async function retryUploads() {
  let sent = 0;
  for (const a of await waitingForR2()) {
    const file = assetPath(a.film, a.path);
    if (!fs.existsSync(file)) continue; // can't happen for a file not yet in R2: the cache is only trimmed once it is
    const now = await r2.hashFile(file);
    if (now.sha256 !== a.sha256) {
      await fileAsset(a.film, a.path); // written again since: record the new bytes
      continue;
    }
    await sendToR2(a.film, a.path, a.sha256, a.bytes);
    sent++;
  }
  waiting = await countWaiting();
  return sent;
}

// ---------- files written where nothing can wait ----------
// The color swap and a carried-over look write files inside a film change, which can't wait on R2: they hand the file
// here, and it's recorded and sent right after. A crash before that is caught by indexUnrecorded.
const later: { film: string; rel: string }[] = [];
let filing: Promise<void> | null = null;
export function fileAssetLater(film: string, rel: string) {
  later.push({ film, rel });
  filing ??= (async () => {
    while (later.length) {
      const { film: f, rel: r } = later.shift()!;
      await fileAsset(f, r).catch(e =>
        console.error(`Couldn't record ${f}/${r}: ${e instanceof Error ? e.message : e}`),
      );
    }
  })().finally(() => {
    filing = null;
  });
}
export const assetsFiled = async () => {
  while (filing) await filing;
};

// Every file in a film's assets/ folder that isn't recorded yet, recorded and sent to R2 now: the safety net for any
// way a file arrives (and for a crash between writing a file and recording it). Runs at start and hourly.
export async function indexUnrecorded(films: string[]) {
  let found = 0;
  for (const film of films) {
    const root = assetsDir(film);
    if (!fs.existsSync(root)) continue;
    const known = new Set(await assetPaths(film));
    for (const rel of walk(root)) {
      if (known.has(rel) || rel.endsWith(".part") || path.basename(rel).startsWith(".")) continue;
      await fileAsset(film, rel);
      found++;
    }
  }
  return found;
}

function* walk(root: string, rel = ""): Generator<string> {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) yield* walk(root, r);
    else if (e.isFile()) yield r;
  }
}

export async function saveAsset(projectId: string, folder: string, base: string, { buffer, mime }: Media) {
  const dir = ensureDir(assetPath(projectId, folder));
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  // Never write over a file: two saves in the same second get -2, -3... so no version is lost.
  let name = `${slug(base, 50)}_${stamp}${extFor(mime)}`;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${slug(base, 50)}_${stamp}-${n}${extFor(mime)}`;
  fs.writeFileSync(path.join(dir, name), buffer, { flag: "wx" });
  const rel = `${folder}/${name}`;
  await fileAsset(projectId, rel);
  return rel;
}

// The file on this Mac, fetched back from R2 first if the cache no longer has it. Marks it used.
export async function localCopy(projectId: string, rel: string): Promise<string> {
  const file = assetPath(projectId, rel);
  if (!fs.existsSync(file)) {
    const a = await getAsset(projectId, rel);
    if (!a || !a.in_r2) throw new HttpError(404, `${rel} isn't in this film's files.`);
    // The assets table says this file is in R2, but R2 itself may disagree (deleted there, or a stale row from
    // a store that's since been reset) - that's the same "can't actually get it" outcome as never having been
    // uploaded, so callers that already know how to skip a missing file (ensureLocal) get the chance to.
    let buf: Buffer;
    try {
      buf = await r2.get(r2.blobKey(a.sha256));
    } catch (e) {
      if (e instanceof ProviderError && e.status === 404)
        throw new HttpError(404, `${rel} isn't in R2, though this film's record says it should be.`);
      throw e;
    }
    if (sha256Of(buf) !== a.sha256)
      throw new Error(`${rel} came back from R2 damaged; the copy there is kept as it is.`);
    ensureDir(path.dirname(file));
    fs.writeFileSync(`${file}.part`, buf);
    fs.renameSync(`${file}.part`, file);
  }
  await touchAssets(projectId, [rel]);
  return file;
}

// Every file a piece of work is about to read, on this Mac before it starts (ffmpeg and friends read paths).
export async function ensureLocal(projectId: string, rels: (string | null | undefined)[]) {
  for (const rel of new Set(rels.filter((r): r is string => !!r))) {
    try {
      await localCopy(projectId, rel);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e; // never recorded: the work reports it as missing
    }
  }
}

// Every file a film's document names (frames, clips, takes, stills, sheets, song, final video, timeline media), on this
// Mac: before work that reads many of them through plain paths (exports, renders, ffmpeg).
const FILE_LIKE = /^[\w.-]+(?:\/[\w.@-]+)*\/[\w.@ -]+\.[A-Za-z0-9]{2,5}$/;
export function filesNamedIn(doc: unknown, out = new Set<string>()): Set<string> {
  if (typeof doc === "string") {
    if (FILE_LIKE.test(doc) && !doc.includes("..")) out.add(doc);
  } else if (Array.isArray(doc)) doc.forEach(x => filesNamedIn(x, out));
  else if (doc && typeof doc === "object") Object.values(doc).forEach(x => filesNamedIn(x, out));
  return out;
}
export const ensureFilmLocal = (projectId: string, ...docs: unknown[]) =>
  ensureLocal(projectId, [...filesNamedIn(docs)]);

export async function readAsset(projectId: string, rel: string) {
  try {
    const file = await localCopy(projectId, rel);
    return { buffer: fs.readFileSync(file), mime: mimeFor(file) };
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

// Accept either a data URL (uploads, crops) or a project asset path.
export async function loadMedia(projectId: string, ref?: string | null) {
  if (!ref) return null;
  return parseDataUrl(ref) || (await readAsset(projectId, ref));
}

// A picture a paid job depends on. Sending the job without it would bill for the wrong result, so it stops here.
export async function needMedia(projectId: string, ref: string | null | undefined, what: string) {
  const media = await loadMedia(projectId, ref);
  if (!media)
    throw new HttpError(
      409,
      `${what} is missing from this film's files (${ref || "nothing set"}). Replace it, then try again.`,
    );
  return media;
}
