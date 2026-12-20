// Every call to the local server goes through here. The build header lets the server refuse saves from an outdated page.
import { track } from "./events.js";
export const BUILD = "2026-11-26.2";
export class ApiError extends Error {
  status: number;
  constructor(msg: string, status: number) {
    super(msg);
    this.status = status;
  }
}

// A response is whatever the route returned, so callers say what they expect.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = any;

// A request that starts a generation, as the page sees it: the kind of picture (or "clip") and the page's own timing.
// A clip's end is seen later, when the jobs poll finds it done (main.tsx).
function generationOf(method: string, path: string): { kind: string; clip: boolean } | null {
  if (method !== "POST") return null;
  const frame = /\/frames\/([^/]+)\/[^/]+\/generate$/.exec(path);
  if (frame) return { kind: frame[1], clip: false };
  if (/\/clips\/[^/]+\/generate$/.test(path)) return { kind: "clip", clip: true };
  if (/\/character\/generate$/.test(path)) return { kind: "sheet", clip: false };
  if (/\/props\/[^/]+\/sheet\/generate$/.test(path)) return { kind: "prop", clip: false };
  return null;
}

export async function api(method: string, path: string, body?: unknown): Promise<Reply> {
  const gen = generationOf(method, path);
  if (!gen) return send(method, path, body);
  const began = Date.now();
  track("generation_started", { kind: gen.kind });
  try {
    const r = await send(method, path, body);
    if (!gen.clip) track("generation_finished", { kind: gen.kind, data: { ok: true, ms: Date.now() - began } });
    return r;
  } catch (e) {
    track("generation_finished", {
      kind: gen.kind,
      data: { ok: false, ms: Date.now() - began, error: e instanceof Error ? e.message.slice(0, 200) : "failed" },
    });
    throw e;
  }
}

async function send(method: string, path: string, body?: unknown): Promise<Reply> {
  let r;
  try {
    r = await fetch(path, {
      method,
      headers: { "X-Darkroom-Build": BUILD, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Can't reach the Darkroom server. Is it still running in Terminal?", 0);
  }
  const j = await r.json().catch(() => ({ error: `The server sent an unreadable response (${r.status}).` }));
  if (!r.ok || j.error) throw new ApiError(j.error || `Server error ${r.status}`, r.status);
  return j;
}

export const get = (p: string) => api("GET", p);
export const post = (p: string, b: unknown = {}) => api("POST", p, b);
export const put = (p: string, b: unknown) => api("PUT", p, b);
