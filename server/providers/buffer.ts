// Buffer's GraphQL API: one post per platform, published now or at a set time.
// Docs: https://developers.buffer.com  (endpoint https://api.buffer.com, Authorization: Bearer <key>)
// The per-platform options (YouTube title, Instagram reel, AI labels) are read from Buffer's own schema
// at first use, so a field Buffer doesn't have is never sent.
import { BUFFER, MOCK } from "../config.js";
import { ProviderError } from "../lib/retry.js";
import { logCall } from "../lib/log.js";
import { errorName, errorText } from "../lib/errors.js";
import type { ProviderJson } from "../lib/types.js";

export const ready = () => MOCK || !!BUFFER.key;
export const SERVICES = ["tiktok", "instagram", "youtube"];

async function gql(
  query: string,
  variables: ProviderJson,
  { projectId = null, purpose = "buffer" }: { projectId?: string | null; purpose?: string } = {},
) {
  if (!BUFFER.key)
    throw new ProviderError("Posting isn't set up yet. Add BUFFER_API_KEY to .env, then restart the server.", {
      provider: "buffer",
    });
  let r, j;
  try {
    r = await fetch(BUFFER.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${BUFFER.key}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(60 * 1000),
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    logCall(projectId, {
      provider: "buffer",
      model: "graphql",
      purpose,
      input: { query, variables },
      error: errorText(e),
    });
    throw new ProviderError(
      errorName(e) === "TimeoutError"
        ? "Buffer didn't answer in time. Check Buffer before posting again, so nothing goes up twice."
        : `Couldn't reach Buffer: ${errorText(e)}`,
      { provider: "buffer" },
    );
  }
  logCall(projectId, {
    provider: "buffer",
    model: "graphql",
    purpose,
    input: { query, variables },
    status: r.status,
    received: j,
  });
  if (r.status === 401 || r.status === 403)
    throw new ProviderError(
      "Buffer refused the API key. Make a new one at publish.buffer.com/settings/api and put it in .env.",
      { status: r.status, provider: "buffer" },
    );
  if (r.status === 429)
    throw new ProviderError("Buffer's API limit for now is used up. Try again in a few minutes.", {
      status: 429,
      provider: "buffer",
    });
  if (!r.ok && !j.data)
    throw new ProviderError(`Buffer ${r.status}: ${(j.errors && j.errors[0] && j.errors[0].message) || r.statusText}`, {
      status: r.status,
      provider: "buffer",
    });
  if (j.errors && j.errors.length && !j.data)
    throw new ProviderError(`Buffer: ${j.errors.map((e: ProviderJson) => e.message).join("; ")}`, {
      provider: "buffer",
    });
  return j;
}

// ---------- schema: which metadata fields exist for each platform ----------
let schema: ProviderJson = null;
const named = (t: ProviderJson) => {
  while (t && !t.name) t = t.ofType;
  return t || {};
};
async function metaSchema(): Promise<ProviderJson> {
  if (schema) return schema;
  if (MOCK) return (schema = KNOWN);
  try {
    schema = await readSchema();
  } catch (e) {
    console.error("Couldn't read Buffer's schema, using the known fields:", errorText(e));
    schema = KNOWN;
  }
  return schema;
}
// Fields known from Buffer's schema (October 2026), used if the schema can't be read.
const KNOWN = {
  tiktok: { isAiGenerated: { kind: "SCALAR", name: "Boolean" } },
  instagram: {
    type: { kind: "ENUM", name: "PostType", values: ["post", "story", "reel"] },
    shouldShareToFeed: { kind: "SCALAR", name: "Boolean" },
    isAiGenerated: { kind: "SCALAR", name: "Boolean" },
  },
  youtube: {
    title: { kind: "SCALAR", name: "String" },
    categoryId: { kind: "SCALAR", name: "String" },
    privacy: { kind: "ENUM", name: "YoutubePrivacy", values: ["public", "private", "unlisted"] },
    madeForKids: { kind: "SCALAR", name: "Boolean" },
    isAiGenerated: { kind: "SCALAR", name: "Boolean" },
  },
};
async function readSchema() {
  const T = (n: string) =>
    `${n}: __type(name: "${n}") { inputFields { name type { kind name ofType { kind name ofType { kind name } } } } }`;
  const top = await gql(`query { ${T("PostInputMetaData")} }`, {}, { purpose: "read schema" });
  const fields = (top.data.PostInputMetaData || {}).inputFields || [];
  const schema = {};
  for (const svc of SERVICES) {
    const f = fields.find((x: ProviderJson) => x.name === svc);
    if (!f) {
      (schema as ProviderJson)[svc] = null;
      continue;
    }
    const typeName = named(f.type).name;
    const sub = await gql(
      `query { t: __type(name: "${typeName}") { inputFields { name type { kind name enumValues { name } ofType { kind name enumValues { name } ofType { kind name enumValues { name } } } } } } }`,
      {},
      { purpose: "read schema" },
    );
    (schema as ProviderJson)[svc] = Object.fromEntries(
      ((sub.data.t || {}).inputFields || []).map((x: ProviderJson) => {
        const t = named(x.type);
        return [x.name, { kind: t.kind, name: t.name, values: (t.enumValues || []).map((v: ProviderJson) => v.name) }];
      }),
    );
  }
  return schema;
}

// Fit a value to the schema: enums are matched case-insensitively, numbers/strings converted, unknown fields dropped.
function fit(spec: ProviderJson, wanted: ProviderJson) {
  if (!spec) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(wanted) as [string, ProviderJson][]) {
    const t = spec[k];
    if (!t || v === undefined || v === null) continue;
    if (t.kind === "ENUM") {
      const m = t.values.find((x: ProviderJson) => x.toLowerCase() === String(v).toLowerCase());
      if (m) out[k] = m;
    } else if (t.name === "Int") out[k] = parseInt(v, 10);
    else if (t.name === "Float") out[k] = Number(v);
    else if (t.name === "Boolean") out[k] = !!v;
    else out[k] = String(v);
  }
  return Object.keys(out).length ? out : null;
}

// ---------- channels ----------
export async function channels() {
  if (MOCK)
    return SERVICES.map(s => ({
      id: `mock-${s}`,
      service: s,
      name: "mock-channel",
      displayName: "mock-channel",
      isDisconnected: false,
    }));
  const a = await gql(`query { account { organizations { id name } } }`, {}, { purpose: "list organizations" });
  const orgs = (a.data.account && a.data.account.organizations) || [];
  const out = [];
  for (const o of orgs) {
    const c = await gql(
      `query { channels(input: { organizationId: ${JSON.stringify(o.id)} }) { id name displayName service isDisconnected isLocked } }`,
      {},
      { purpose: "list channels" },
    );
    out.push(...(c.data.channels || []));
  }
  return out;
}

// The channel to use for each platform: the one named in .env, else the first connected one.
export async function channelFor(service: ProviderJson) {
  const all = (await channels()).filter(c => String(c.service).toLowerCase() === service);
  return (
    all.find(c => c.id === (BUFFER.channels as Record<string, string>)[service]) ||
    all.find(c => !c.isDisconnected && !c.isLocked) ||
    all[0] ||
    null
  );
}

// ---------- posts ----------
// one: { service, channelId, text, videoUrl, title, aiLabel, scheduleAt }
export async function createPost(projectId: string, one: ProviderJson) {
  if (MOCK) return { id: `mock-post-${one.service}-${Date.now()}`, status: one.scheduleAt ? "scheduled" : "sending" };
  const s = await metaSchema();
  const wanted: ProviderJson = (<Record<string, ProviderJson>>{
    tiktok: { isAiGenerated: one.aiLabel },
    instagram: { type: "reel", shouldShareToFeed: true, isAiGenerated: one.aiLabel },
    youtube: {
      title: (one.title || "").slice(0, 100),
      categoryId: "1",
      privacy: "public",
      madeForKids: false,
      isAiGenerated: one.aiLabel,
    },
  })[one.service];
  const meta = fit(s[one.service], wanted);
  const input = {
    channelId: one.channelId,
    text: one.text || "",
    schedulingType: "automatic",
    mode: one.scheduleAt ? "customScheduled" : "shareNow",
    ...(one.scheduleAt ? { dueAt: new Date(one.scheduleAt).toISOString() } : {}),
    assets: [{ video: { url: one.videoUrl } }],
    ...(meta ? { metadata: { [one.service]: meta } } : {}),
  };
  const j = await gql(
    `mutation($input: CreatePostInput!) { createPost(input: $input) {
      ... on PostActionSuccess { post { id status dueAt externalLink } }
      ... on MutationError { message } } }`,
    { input },
    { projectId, purpose: `post to ${one.service}` },
  );
  const r = j.data && j.data.createPost;
  if (!r)
    throw new ProviderError(
      `Buffer didn't accept the ${one.service} post: ${(j.errors || []).map((e: ProviderJson) => e.message).join("; ") || "no answer"}`,
      { provider: "buffer" },
    );
  if (r.message && !r.post) throw new ProviderError(`Buffer (${one.service}): ${r.message}`, { provider: "buffer" });
  return r.post;
}

// Where a post is: status (draft, scheduled, sending, sent, error), the link once it's up, the error if any.
export async function post(projectId: string, id: string) {
  // Test mode: an id starting "mock-fail" comes back failed the way Buffer reports a failed publish.
  if (MOCK && id.startsWith("mock-fail"))
    return { id, status: "error", error: { message: "An unknown error has occurred. Please retry the post again." } };
  if (MOCK) return { id, status: "sent", externalLink: null };
  const q = (sub: ProviderJson) =>
    `query { post(input: { id: ${JSON.stringify(id)} }) { id status sentAt dueAt externalLink ${sub} } }`;
  let j;
  try {
    j = await gql(q("error { message }"), {}, { projectId, purpose: "post status" });
  } catch {
    j = await gql(q(""), {}, { projectId, purpose: "post status" });
  }
  return j.data && j.data.post;
}

// Per-post stats, pulled by Buffer from each network about once a day. Needs a personal API key (yours is).
// Returns { metrics: { views: 1200, reactions: 80, averageTimeWatched: 6.1, ... }, updatedAt, externalLink }.
export async function postMetrics(projectId: string, id: string) {
  if (MOCK) return { metrics: mockMetrics(id), updatedAt: new Date().toISOString(), externalLink: null };
  const j = await gql(
    `query { post(input: { id: ${JSON.stringify(id)} }) { id status externalLink metrics { type value unit } metricsUpdatedAt } }`,
    {},
    { projectId, purpose: "post stats" },
  );
  const p = j.data && j.data.post;
  if (!p) return null;
  return {
    metrics: Object.fromEntries((p.metrics || []).map((m: ProviderJson) => [m.type, m.value])),
    updatedAt: p.metricsUpdatedAt || null,
    externalLink: p.externalLink || null,
  };
}
function mockMetrics(id: string) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const days = 1 + ((Date.now() / 864e5) % 1),
    views = Math.round((800 + (h % 9000)) * days);
  return {
    views,
    reach: Math.round(views * 0.8),
    reactions: Math.round(views * 0.06),
    comments: Math.round(views * 0.004),
    shares: Math.round(views * 0.01),
    saves: Math.round(views * 0.008),
    averageTimeWatched: 4 + (h % 90) / 10,
    follows: Math.round(views * 0.002),
  };
}

export const _fit = fit; // for tests
