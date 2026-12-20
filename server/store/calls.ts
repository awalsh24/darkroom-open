// Every model call, kept complete: the full request and reply go to R2 as one gzipped file
// (calls/<film>/<id>.json.gz); any picture inside is stored once by its hash (blobs/sha256/<hash>) and the log points at
// it, so a picture sent or received is never saved twice. Postgres keeps one small index row per call.
//
// A log can never hold up a film save: logCall only adds to a queue and returns. A background writer sends the queue,
// one call at a time, over its own database connection, so a slow or failing log never takes a connection a save needs.
// A call that still can't be written after 3 tries goes to projects/_pending-logs/ and is sent at the next start.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PATHS } from "../config.js";
import * as r2 from "../providers/r2.js";
import { logQuery, t } from "./db.js";

export interface CallLog {
  film: string | null;
  at: string;
  provider: string;
  model: string;
  purpose: string;
  seconds?: number | null;
  error?: string | null;
  body: unknown; // the request and reply, exactly as sent and received
}

const TRIES = 3;
const RETRY_MS = 2000;
export const pendingDir = () => path.join(PATHS.projects, "_pending-logs");

// For tests only: wait here before the upload or the index row, to stand in for a slow R2 or database.
export const testHooks: { beforeUpload?: () => Promise<void>; beforeInsert?: () => Promise<void> } = {};

// ---------- pictures inside a log ----------
interface Inline {
  mime: string;
  data: string;
}
function inlineOf(v: Record<string, unknown>): Inline | null {
  const a = v.inline_data as { mime_type?: string; data?: string } | undefined;
  const b = v.inlineData as { mimeType?: string; data?: string } | undefined;
  if (a && typeof a.data === "string") return { mime: a.mime_type || "", data: a.data };
  if (b && typeof b.data === "string") return { mime: b.mimeType || "", data: b.data };
  return null;
}

// The body with every inline picture replaced by { media, sha256, bytes }, each picture uploaded once by hash.
export async function extractMedia(body: unknown): Promise<unknown> {
  if (Array.isArray(body)) return Promise.all(body.map(extractMedia));
  if (!body || typeof body !== "object") return body;
  const o = body as Record<string, unknown>;
  const pic = inlineOf(o);
  if (pic) {
    const buf = Buffer.from(pic.data, "base64");
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    // Usually there already: a reply's picture is the same bytes as the asset saved from it.
    if ((await r2.head(r2.blobKey(sha256))) !== buf.length)
      await r2.put(r2.blobKey(sha256), buf, pic.mime || "application/octet-stream");
    return { media: pic.mime, sha256, bytes: buf.length };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = await extractMedia(v);
  return out;
}

// ---------- writing one call ----------
const newId = () => `${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${crypto.randomBytes(4).toString("hex")}`;

export async function writeCall(c: CallLog, id = newId()): Promise<string> {
  await testHooks.beforeUpload?.();
  const body = await extractMedia(c.body);
  const gz = zlib.gzipSync(JSON.stringify({ ...c, body }));
  const key = `calls/${c.film || "_"}/${id}.json.gz`;
  await r2.put(key, gz, "application/gzip");
  await testHooks.beforeInsert?.();
  await logQuery(
    `INSERT INTO ${await t("calls")} (id, film, at, provider, model, purpose, seconds, error, body_key, body_bytes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING`,
    [id, c.film, c.at, c.provider, c.model, c.purpose, c.seconds ?? null, c.error ?? null, key, gz.length],
  );
  return id;
}

// Read a call back whole: its index row's body, unzipped (pictures stay as references to blobs/sha256/<hash>).
export async function readCallBody(key: string): Promise<CallLog> {
  return JSON.parse(zlib.gunzipSync(await r2.get(key)).toString("utf8"));
}

// ---------- the queue ----------
const queue: { c: CallLog; id: string }[] = [];
let draining: Promise<void> | null = null;

export function enqueueCall(c: CallLog) {
  queue.push({ c, id: newId() });
  draining ??= drain().finally(() => {
    draining = null;
  });
}

// Resolves once everything queued so far is written (or set aside in _pending-logs). Tests and shutdown use it.
export const callsSettled = async () => {
  while (draining) await draining;
};

async function drain() {
  while (queue.length) {
    const { c, id } = queue.shift()!;
    await writeOrSetAside(c, id);
  }
}

async function writeOrSetAside(c: CallLog, id: string) {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    try {
      await writeCall(c, id);
      return;
    } catch (e) {
      if (attempt === TRIES) {
        fs.mkdirSync(pendingDir(), { recursive: true });
        fs.writeFileSync(path.join(pendingDir(), `${id}.json`), JSON.stringify(c));
        console.error(`A call log couldn't be saved (${e instanceof Error ? e.message : e}); kept in _pending-logs.`);
        return;
      }
      await new Promise(r => setTimeout(r, RETRY_MS * attempt));
    }
  }
}

// At start: send the calls set aside last time. Each file goes only once its log is safely written; one that still
// fails stays for the next start.
export async function sendPendingCalls(): Promise<{ sent: number; left: number }> {
  if (!fs.existsSync(pendingDir())) return { sent: 0, left: 0 };
  let sent = 0,
    left = 0;
  for (const f of fs.readdirSync(pendingDir()).filter(n => n.endsWith(".json"))) {
    const file = path.join(pendingDir(), f);
    try {
      await writeCall(JSON.parse(fs.readFileSync(file, "utf8")), f.replace(/\.json$/, ""));
      fs.rmSync(file); // written and confirmed: this was only the hand-off copy
      sent++;
    } catch {
      left++;
    }
  }
  return { sent, left };
}
