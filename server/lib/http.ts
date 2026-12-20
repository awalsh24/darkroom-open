// Tiny HTTP helpers and a router. No dependencies.
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { z } from "zod";

export const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
};

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// A reply as JSON. A promise inside it means something wasn't awaited: JSON would quietly turn it into {} (the
// films list came back empty that way once), so it fails loudly instead, saying where.
export function replyJson(body: unknown, indent?: number): string {
  const where = promiseIn(body, []);
  if (where !== null) throw new Error(`A reply held an unfinished promise at "${where}" (an await is missing).`);
  return JSON.stringify(body, null, indent);
}

// The path to the first promise inside a value, or null. Replies are small, so walking them costs nothing.
function promiseIn(value: unknown, path: string[], seen = new Set<object>()): string | null {
  if (!value || typeof value !== "object") return null;
  if (typeof (value as { then?: unknown }).then === "function") return path.join(".");
  if (seen.has(value)) return null;
  seen.add(value);
  for (const [k, v] of Object.entries(value)) {
    const found = promiseIn(v, [...path, k], seen);
    if (found !== null) return found;
  }
  return null;
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  const json = replyJson(body);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(json);
}

export function sendFile(res: ServerResponse, file: string, req?: IncomingMessage) {
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return sendJson(res, 404, { error: "Not found" });
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const size = fs.statSync(file).size;
  const range = req && req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range && (type.startsWith("video/") || type.startsWith("audio/"))) {
    // lets the browser scrub videos and audio
    const start = range[1] ? Number(range[1]) : 0,
      end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
    });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Cache-Control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

export function readJson(req: IncomingMessage, limitBytes = 60 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new HttpError(413, "That upload is too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {});
      } catch {
        reject(new HttpError(400, "The request was not valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

// Routes look like "POST /api/projects/:id/images". Params are passed to the handler. A route that takes a body names
// its schema, and the handler receives the checked body.
export type Params = Record<string, string>;
type Handler<B> = (params: Params, body: B) => unknown;
interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  handler: Handler<never>;
  schema?: z.ZodType;
}

function checked(schema: z.ZodType | undefined, body: unknown): unknown {
  if (!schema) return body;
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const first = r.error.issues[0];
  const where = first.path.length ? `${first.path.join(".")}: ` : "";
  throw new HttpError(400, `That request wasn't valid. ${where}${first.message}`);
}

export function createRouter() {
  const routes: Route[] = [];
  const add = (method: string, pattern: string, handler: Handler<never>, schema?: z.ZodType) => {
    const keys: string[] = [];
    const re = new RegExp(
      "^" +
        pattern.replace(/:([a-zA-Z]+)/g, (_, k: string) => {
          keys.push(k);
          return "([^/]+)";
        }) +
        "$",
    );
    routes.push({ method, re, keys, handler, schema });
  };
  const match = (method: string, pathname: string) => {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(pathname);
      if (m)
        return {
          handler: (params: Params, body: unknown) => (r.handler as Handler<unknown>)(params, checked(r.schema, body)),
          params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])),
        };
    }
    return null;
  };
  // A GET's query string, for routes that read one, is always text.
  const get = (pattern: string, handler: Handler<Record<string, string>>) => add("GET", pattern, handler);
  function verb(method: string) {
    function route(pattern: string, handler: (params: Params) => unknown): void;
    function route<S extends z.ZodType>(pattern: string, schema: S, handler: Handler<z.infer<S>>): void;
    function route<S extends z.ZodType>(
      pattern: string,
      a: S | ((params: Params) => unknown),
      b?: Handler<z.infer<S>>,
    ): void {
      if (typeof a === "function") add(method, pattern, a);
      else add(method, pattern, b as Handler<never>, a);
    }
    return route;
  }
  return { get, post: verb("POST"), put: verb("PUT"), match };
}

export type Router = ReturnType<typeof createRouter>;
