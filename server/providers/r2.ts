// Cloudflare R2: the copy of every film that survives losing this Mac. Media is stored by content (blobs/sha256/<hash>),
// so a file is uploaded once however many films or versions use it, and its key proves what its bytes are.
// Every upload carries its sha256, which R2 checks on receipt. Test mode keeps the same calls in a local folder.
// Docs: developers.cloudflare.com/r2/api/s3/api/
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { MOCK, PATHS, R2 } from "../config.js";
import { canonicalQuery, rfc3986, signRequest } from "../lib/sigv4.js";
import { ensureDir } from "../lib/fsx.js";
import { ProviderError, withRetry } from "../lib/retry.js";
import { errorText } from "../lib/errors.js";

export const ready = () => MOCK || !!(R2.endpoint && R2.keyId && R2.secret && R2.bucket);

export const blobKey = (sha256: string) => `blobs/sha256/${sha256}`;
const sha256 = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest();

// Each path segment percent-encoded once (RFC 3986), as the signature expects.
export const objectPath = (key: string) => "/" + key.split("/").map(rfc3986).join("/");

export interface Listed {
  key: string;
  size: number;
}

const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

// One page of ListObjectsV2. The reply is a fixed, flat shape, so two patterns read it without an XML library.
export function parseList(xml: string): { items: Listed[]; next: string | null } {
  const items = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, c]) => ({
    key: unescapeXml((/<Key>([\s\S]*?)<\/Key>/.exec(c) || [])[1] || ""),
    size: Number((/<Size>(\d+)<\/Size>/.exec(c) || [])[1] || 0),
  }));
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = truncated
    ? unescapeXml((/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml) || [])[1] || "")
    : "";
  return { items, next: next || null };
}

// ---------- the real store ----------
const MIN_TIMEOUT_MS = 60_000;
const BYTES_PER_MS = 200; // allow uploads down to about 1.6 Mbit/s before giving up
// Whole milliseconds: AbortSignal.timeout refuses a fraction.
export const timeoutFor = (bytes: number) => Math.max(MIN_TIMEOUT_MS, Math.ceil(bytes / BYTES_PER_MS));

// Putting, getting and listing an object are safe to repeat, so a dropped connection or a 5xx is tried again,
// signed afresh each time (the signature carries the time).
const call = (method: string, key: string, opts: CallOptions = {}) => withRetry(() => once(method, key, opts));

async function once(method: string, key: string, { body, query, headers = {} }: CallOptions) {
  const url = `${R2.endpoint.replace(/\/$/, "")}/${encodeURIComponent(R2.bucket)}${key ? objectPath(key) : ""}${query ? `?${query}` : ""}`;
  const payload = body || Buffer.alloc(0);
  const signed = signRequest({
    method,
    url,
    headers,
    payloadHash: sha256(payload).toString("hex"),
    region: "auto",
    service: "s3",
    keyId: R2.keyId,
    secret: R2.secret,
  });
  delete signed.host; // fetch sets it, from the same URL
  let r: Response;
  try {
    r = await fetch(url, {
      method,
      headers: signed,
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.timeout(timeoutFor(payload.length)),
    });
  } catch (e) {
    throw new ProviderError(`Couldn't reach R2: ${errorText(e)}`, { provider: "r2", retryable: true });
  }
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1] || r.status;
    throw new ProviderError(`R2 ${method} ${key || "(bucket)"} failed: ${code}`, {
      provider: "r2",
      status: r.status,
      retryable: r.status >= 500,
    });
  }
  return r;
}

interface CallOptions {
  body?: Buffer;
  query?: string;
  headers?: Record<string, string>;
}

// ---------- test mode: the same calls, in a folder ----------
const mockDir = () => path.join(PATHS.projects, "_r2-test");
const mockPath = (key: string) => {
  const base = mockDir(),
    p = path.resolve(base, key);
  if (!p.startsWith(base + path.sep)) throw new Error("Bad key.");
  return p;
};
function* walk(dir: string): Generator<string> {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

// ---------- the calls ----------
export async function put(key: string, body: Buffer, contentType = "application/octet-stream") {
  const digest = sha256(body);
  const blob = /^blobs\/sha256\/([0-9a-f]{64})$/.exec(key);
  if (blob && blob[1] !== digest.toString("hex"))
    throw new Error(`The bytes for ${key} didn't match its hash: the file changed or is damaged.`);
  if (MOCK) {
    ensureDir(path.dirname(mockPath(key)));
    fs.writeFileSync(mockPath(key), body);
    return;
  }
  await call("PUT", key, {
    body,
    headers: { "content-type": contentType, "x-amz-checksum-sha256": digest.toString("base64") },
  });
}

export async function get(key: string): Promise<Buffer> {
  if (MOCK) {
    try {
      return fs.readFileSync(mockPath(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        throw new ProviderError(`R2 GET ${key} failed: NoSuchKey`, { provider: "r2", status: 404 });
      throw e;
    }
  }
  return Buffer.from(await (await call("GET", key)).arrayBuffer());
}

// A file's sha256 and size, read as a stream (final videos can be gigabytes).
export async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const h = crypto.createHash("sha256");
  let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) {
    h.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { sha256: h.digest("hex"), bytes };
}

// Upload a file as a stream under its hash. R2 checks the bytes against the sha256 sent with them, so a file that
// changed or got damaged on the way is refused rather than stored.
export async function putFile(key: string, file: string, sha256: string, bytes: number, contentType?: string) {
  const blob = /^blobs\/sha256\/([0-9a-f]{64})$/.exec(key);
  if (blob && blob[1] !== sha256) throw new Error(`The bytes for ${key} didn't match its hash.`);
  if (MOCK) {
    const actual = await hashFile(file);
    if (actual.sha256 !== sha256 || actual.bytes !== bytes)
      throw new Error(`The bytes for ${key} didn't match its hash: the file changed or is damaged.`);
    ensureDir(path.dirname(mockPath(key)));
    fs.copyFileSync(file, mockPath(key));
    return;
  }
  await withRetry(async () => {
    const url = `${R2.endpoint.replace(/\/$/, "")}/${encodeURIComponent(R2.bucket)}${objectPath(key)}`;
    const headers = signRequest({
      method: "PUT",
      url,
      headers: {
        "content-length": String(bytes),
        "content-type": contentType || "application/octet-stream",
        "x-amz-checksum-sha256": Buffer.from(sha256, "hex").toString("base64"),
      },
      payloadHash: "UNSIGNED-PAYLOAD",
      region: "auto",
      service: "s3",
      keyId: R2.keyId,
      secret: R2.secret,
    });
    delete headers.host;
    let r: Response;
    try {
      r = await fetch(url, {
        method: "PUT",
        headers,
        body: Readable.toWeb(fs.createReadStream(file)) as ReadableStream,
        duplex: "half",
        signal: AbortSignal.timeout(timeoutFor(bytes)),
      } as RequestInit);
    } catch (e) {
      throw new ProviderError(`Couldn't reach R2: ${errorText(e)}`, { provider: "r2", retryable: true });
    }
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1] || r.status;
      throw new ProviderError(`R2 PUT ${key} failed: ${code}`, {
        provider: "r2",
        status: r.status,
        retryable: r.status >= 500,
      });
    }
  });
}

// An object's size, or null when R2 doesn't have it.
export async function head(key: string): Promise<number | null> {
  if (MOCK) return fs.existsSync(mockPath(key)) ? fs.statSync(mockPath(key)).size : null;
  try {
    const r = await call("HEAD", key);
    return Number(r.headers.get("content-length"));
  } catch (e) {
    if (e instanceof ProviderError && e.status === 404) return null;
    throw e;
  }
}

// Remove one object (a snapshot past its 30 days). Removing one that's already gone is fine.
export async function remove(key: string) {
  if (MOCK) {
    fs.rmSync(mockPath(key), { force: true });
    return;
  }
  await call("DELETE", key);
}

export async function* list(prefix = ""): AsyncGenerator<Listed> {
  if (MOCK) {
    const base = mockDir();
    const all = [...walk(base)]
      .map(p => ({ key: path.relative(base, p).split(path.sep).join("/"), size: fs.statSync(p).size }))
      .filter(x => x.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key));
    yield* all;
    return;
  }
  let next: string | null = null;
  do {
    const q = canonicalQuery({ "list-type": "2", prefix, ...(next ? { "continuation-token": next } : {}) });
    const page = parseList(await (await call("GET", "", { query: q })).text());
    yield* page.items;
    next = page.next;
  } while (next);
}
