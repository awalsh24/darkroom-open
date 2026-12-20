// Post step: the final video (edited in CapCut) goes to TikTok, Instagram and YouTube in one go, now or
// at a set time. Posts go through Buffer's API; the video is hosted on Cloudinary while it posts (Buffer
// only takes a public link) and deleted there once every platform has it. Every post is recorded.
import { localCopy } from "./assets.js";
import type { ProviderJson } from "../lib/types.js";
import type { Captions, Film, Post, Shot } from "../../shared/types.js";
import crypto from "node:crypto";
import path from "node:path";
import { HttpError } from "../lib/http.js";
import { errorText } from "../lib/errors.js";
import { CLOUDINARY } from "../config.js";
import * as buffer from "../providers/buffer.js";
import * as cloudinary from "../providers/cloudinary.js";
import * as gemini from "../providers/gemini.js";
import { template } from "../prompts/templates.js";
import { mutate, loadProject, listProjects } from "./projects.js";
import { fileToPost, verticalForShorts } from "./postcopy.js";

export const PLATFORMS = ["tiktok", "instagram", "youtube"];
export const ready = () => buffer.ready() && cloudinary.ready();
export const setup = () => ({
  buffer: buffer.ready(),
  hosting: cloudinary.ready(),
  hostingInvalid: CLOUDINARY.invalid,
});

// Which platforms Buffer can post to right now, by name.
export async function accounts() {
  const st = setup();
  if (!st.buffer) return { ready: false, ...st, platforms: {} };
  try {
    const all = await buffer.channels();
    const platforms = Object.fromEntries(
      await Promise.all(
        PLATFORMS.map(async k => {
          const c = await buffer.channelFor(k);
          return [
            k,
            c
              ? { connected: !c.isDisconnected, reauth: !!c.isDisconnected, handle: c.displayName || c.name || "" }
              : { connected: false },
          ];
        }),
      ),
    );
    return {
      ready: ready(),
      ...st,
      platforms,
      others: all.filter(c => !PLATFORMS.includes(String(c.service).toLowerCase())).map(c => c.service),
    };
  } catch (e) {
    return { ready: ready(), ...st, error: errorText(e), platforms: {} };
  }
}

// Draft captions from the script and voiceover. Text only, so it costs a fraction of a cent.
export async function draftCaptions(projectId: string) {
  const p = await loadProject(projectId);
  const vo = p.shots
    .map((s: Shot) => s.vo)
    .filter(Boolean)
    .join(" ");
  const r = await gemini.json({
    system: template("writer/captions.md"),
    prompt: `TITLE: ${p.title}\nSCRIPT: ${p.script || "(none)"}\nVOICEOVER: ${vo || "(none)"}`,
    projectId,
    purpose: "draft captions",
  });
  return mutate(projectId, (q: Film) => {
    q.captions = {
      ...(q.captions || {}),
      tiktok: r.tiktok || "",
      instagram: r.instagram || "",
      youtubeTitle: (r.youtube_title || "").slice(0, 100),
      youtubeDescription: r.youtube_description || "",
      tags: Array.isArray(r.tags) ? r.tags.slice(0, 15) : [],
    };
  });
}

export async function start(
  projectId: string,
  { platforms = [], scheduleAt = null }: { platforms?: string[]; scheduleAt?: string | null } = {},
) {
  const p = await loadProject(projectId),
    c = p.captions || {};
  const chosen = platforms.filter(x => PLATFORMS.includes(x));
  if (!ready())
    throw new HttpError(
      409,
      "Posting isn't set up yet. Add BUFFER_API_KEY and CLOUDINARY_URL to .env, then restart the server.",
    );
  if (!p.final || !p.final.file) throw new HttpError(409, "Add the final video from CapCut first.");
  if (!chosen.length) throw new HttpError(400, "Pick at least one platform.");
  if (chosen.includes("youtube") && !(c.youtubeTitle || "").trim()) throw new HttpError(400, "YouTube needs a title.");
  if (scheduleAt && !(new Date(scheduleAt) > new Date(Date.now() + 60 * 1000)))
    throw new HttpError(400, "The scheduled time has to be in the future.");
  if ((p.posts || []).some(x => x.status === "posting" && !x.scheduleAt))
    throw new HttpError(409, "A post is still going out. Wait for it to finish before posting again.");

  // Find each platform's channel before uploading anything.
  const ch: Record<string, ProviderJson> = {};
  for (const k of chosen) ch[k] = await buffer.channelFor(k);
  const missing = chosen.filter(k => !ch[k] || ch[k].isDisconnected);
  if (missing.length)
    throw new HttpError(
      409,
      `${missing.map(k => NAMES[k]).join(" and ")} ${missing.length === 1 ? "isn't" : "aren't"} connected in Buffer. Connect ${missing.length === 1 ? "it" : "them"} at publish.buffer.com, then check again.`,
    );

  const post: Post = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    platforms: chosen,
    captions: { ...c },
    file: p.final.file,
    scheduleAt: scheduleAt || null,
    status: "posting",
    stage: "uploading",
    results: Object.fromEntries(chosen.map(k => [k, { state: "working" }])),
    tags: tagsFor(p),
  };
  // Re-check "already posting" inside the same locked write as the append: the check above reads a snapshot
  // taken before the lock, so two Post clicks close together (or a client retry) can both pass it and then both
  // race deliver() over the same final file — two ffmpeg encodes writing the same postcopy temp path at once,
  // which fails with a "shifting data"/"Error writing trailer" crash. Only this check, made atomic with the
  // append, actually stops a second job from starting.
  const project = await mutate(projectId, (q: Film) => {
    if ((q.posts || []).some(x => x.status === "posting" && !x.scheduleAt))
      throw new HttpError(409, "A post is still going out. Wait for it to finish before posting again.");
    q.posts = [...(q.posts || []), post];
  });
  // Answer right away so the page shows "Uploading…" at once; the upload (often 10+ seconds) and the Buffer posts
  // happen in the background and land in the post's status, which the page polls.
  deliver(projectId, post.id, { chosen, ch, c, file: p.final.file, scheduleAt }).catch(e =>
    settle(projectId, post.id, (x: ProviderJson) => {
      x.status = "failed";
      x.stage = null;
      x.error = errorText(e);
      for (const k of x.platforms)
        if (x.results[k].state === "working") x.results[k] = { state: "failed", error: errorText(e) };
    }).catch(() => {}),
  );
  return project;
}

interface Delivery {
  chosen: string[];
  ch: Record<string, ProviderJson>;
  c: Captions;
  file: string;
  scheduleAt?: string | null;
}

async function deliver(projectId: string, postId: string, { chosen, ch, c, file, scheduleAt }: Delivery) {
  // Over the hosting's 100 MB, or bigger than 1080p: post a 1080p copy (the original stays as it is).
  const send = await fileToPost(await localCopy(projectId, file), (msg: string) =>
    settle(projectId, postId, (x: ProviderJson) => {
      x.stage = "preparing";
      x.stageNote = msg;
    }).catch(() => {}),
  );
  if (send.copied)
    await settle(projectId, postId, (x: ProviderJson) => {
      x.stage = "uploading";
      x.postedCopy = path.basename(send.file);
    });
  const media = await cloudinary.upload(projectId, send.file);
  await settle(projectId, postId, (x: ProviderJson) => {
    x.media = { publicId: media.publicId, url: media.url };
  });
  const shorts = chosen.includes("youtube") ? await hostShortsCopy(projectId, postId, file) : null;
  await settle(projectId, postId, (x: ProviderJson) => {
    x.stage = "sending";
  });

  const text: Record<string, string | undefined> = {
    tiktok: c.tiktok,
    instagram: c.instagram,
    youtube: c.youtubeDescription,
  };
  for (const k of chosen) {
    const one = { channelId: ch[k].id, text: text[k] || "", c, scheduleAt };
    const url = k === "youtube" && shorts ? shorts.url : media.url;
    await sendOne(projectId, postId, k, { ...one, url }, { retryIfAsked: true });
  }
  await settle(projectId, postId, (x: ProviderJson) => {
    x.stage = null;
  });
  return finish(projectId, postId);
}

// The vertical copy for YouTube Shorts, hosted beside the main video. null when the film is already vertical.
async function hostShortsCopy(projectId: string, postId: string, file: string) {
  const copy = await verticalForShorts(await localCopy(projectId, file), (msg: string) =>
    settle(projectId, postId, (x: ProviderJson) => {
      x.stage = "preparing";
      x.stageNote = msg;
    }).catch(() => {}),
  );
  if (!copy) return null;
  const hosted = await cloudinary.upload(projectId, copy);
  await settle(projectId, postId, (x: ProviderJson) => {
    x.youtubeMedia = { publicId: hosted.publicId, url: hosted.url };
  });
  return hosted;
}

// Buffer's own wording when a post failed for a passing reason and can simply be sent again. A timeout never counts:
// the post may already be up, and sending again could post it twice.
export const askedToRetry = (message: unknown) => {
  const m = String(message || "");
  return (
    /retry|try again|temporar|unknown error/i.test(m) &&
    !/answer in time|timed? ?out|Check Buffer before posting again/i.test(m)
  );
};

interface One {
  channelId: string;
  text: string;
  url: string;
  c: Captions;
  scheduleAt?: string | null;
}

// Send one platform's post. retryIfAsked: when Buffer refuses it and asks for a retry, send it once more right away.
async function sendOne(projectId: string, postId: string, k: string, one: One, { retryIfAsked = false } = {}) {
  const create = () =>
    buffer.createPost(projectId, {
      service: k,
      channelId: one.channelId,
      text: one.text,
      videoUrl: one.url,
      title: one.c.youtubeTitle,
      aiLabel: one.c.aiLabel !== false,
      scheduleAt: one.scheduleAt,
    });
  let r,
    retried = false;
  try {
    r = await create();
  } catch (e) {
    if (!retryIfAsked || !askedToRetry(errorText(e))) return failed(projectId, postId, k, errorText(e));
    retried = true;
    try {
      r = await create();
    } catch (again) {
      return failed(projectId, postId, k, errorText(again), true);
    }
  }
  await settle(projectId, postId, (x: ProviderJson) => {
    x.results[k] = {
      state: one.scheduleAt ? "scheduled" : "working",
      bufferId: r.id,
      autoRetried: retried || undefined,
    };
  });
}

const failed = (projectId: string, postId: string, k: string, error: string, autoRetried = false) =>
  settle(projectId, postId, (x: ProviderJson) => {
    x.results[k] = { state: "failed", error, autoRetried: autoRetried || undefined };
  });

// The hosted video a platform posts from, uploading it again if it was already taken down.
async function hostedFor(projectId: string, postId: string, k: string) {
  const post = ((await loadProject(projectId)).posts || []).find(x => x.id === postId) as Post;
  if (k === "youtube" && post.youtubeMedia && !post.youtubeMedia.deleted) return post.youtubeMedia.url as string;
  if (k !== "youtube" && post.media && !post.media.deleted) return post.media.url as string;
  if (k === "youtube") {
    const shorts = await hostShortsCopy(projectId, postId, post.file);
    if (shorts) return shorts.url;
  }
  const send = await fileToPost(await localCopy(projectId, post.file));
  const media = await cloudinary.upload(projectId, send.file);
  await settle(projectId, postId, (x: ProviderJson) => {
    x.media = { publicId: media.publicId, url: media.url };
  });
  return media.url;
}

// Send one failed platform again: the Retry button, or the one automatic retry after Buffer asks for it.
export async function retryPlatform(projectId: string, postId: string, k: string, { auto = false } = {}) {
  const post = ((await loadProject(projectId)).posts || []).find(x => x.id === postId);
  if (!post) throw new HttpError(404, "No such post.");
  const r = post.results[k];
  if (!r) throw new HttpError(404, `This post didn't go to ${NAMES[k] || k}.`);
  if (!auto && r.state !== "failed")
    throw new HttpError(
      409,
      `${NAMES[k]} isn't marked failed, so it may already be up. Check the app before posting again.`,
    );
  const channel = await buffer.channelFor(k);
  if (!channel || channel.isDisconnected)
    throw new HttpError(409, `${NAMES[k]} isn't connected in Buffer. Connect it at publish.buffer.com, then retry.`);
  await settle(projectId, postId, (x: ProviderJson) => {
    x.results[k] = { state: "working", autoRetried: auto || r.autoRetried || undefined };
    x.status = "posting";
  });
  try {
    const url = await hostedFor(projectId, postId, k);
    const text: Record<string, string | undefined> = {
      tiktok: post.captions.tiktok,
      instagram: post.captions.instagram,
      youtube: post.captions.youtubeDescription,
    };
    await sendOne(projectId, postId, k, { channelId: channel.id, text: text[k] || "", url, c: post.captions });
    if (auto)
      await settle(projectId, postId, (x: ProviderJson) => {
        x.results[k].autoRetried = true;
      });
  } catch (e) {
    await failed(projectId, postId, k, errorText(e), auto || !!r.autoRetried);
  }
  return finish(projectId, postId);
}

// What Analytics compares films on, recorded at posting time so later edits to the project don't change it.
export function tagsFor(p: Film) {
  const hook = (p.shots.find((s: Shot) => (s.vo || "").trim()) || {}).vo || "";
  return {
    hook: hook.trim(),
    seconds: (p.final && p.final.seconds) || p.shots.reduce((a, s: Shot) => a + (+s.dur || 0), 0),
    song: ((p.captions || {}).song || "").trim(),
    format: p.format,
    shots: p.shots.length,
  };
}

const NAMES: Record<string, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube" };
const settle = (projectId: string, postId: string, fn: ProviderJson) =>
  mutate(projectId, (q: Film) => {
    const x = (q.posts || []).find(y => y.id === postId);
    if (x) fn(x);
  });

// Work out the post's overall state; once every platform is done or failed, take the video off Cloudinary.
async function finish(projectId: string, postId: string) {
  const cleanup: ("media" | "youtubeMedia")[] = [];
  const p = await mutate(projectId, (q: Film) => {
    const x = (q.posts || []).find(y => y.id === postId);
    if (!x) return;
    const st = x.platforms.map(k => x.results[k].state);
    if (st.every((s: string) => s === "done")) x.status = "done";
    else if (st.every((s: string) => s === "done" || s === "failed"))
      x.status = st.some((s: string) => s === "done") ? "partial" : "failed";
    else if (st.every((s: string) => s === "scheduled" || s === "done" || s === "failed")) x.status = "scheduled";
    else x.status = "posting";
    if (["done", "partial", "failed"].includes(x.status))
      for (const f of ["media", "youtubeMedia"] as const) if (x[f] && !x[f]?.deleted) cleanup.push(f);
  });
  // Every platform is settled: take the hosted copies down (keeps the free plan's storage low).
  for (const f of cleanup) {
    const post = ((await loadProject(projectId)).posts || []).find(x => x.id === postId);
    const id = post?.[f]?.publicId;
    try {
      if (id) await cloudinary.destroy(projectId, id);
      await settle(projectId, postId, (x: ProviderJson) => {
        if (x[f]) x[f].deleted = true;
      });
    } catch (e) {
      console.error("Couldn't remove the hosted video:", errorText(e));
    }
  }
  return p;
}

// Sending runs in the server, so a restart mid-send (a code change, a crash) stops it. On start, any post left
// mid-send is settled honestly: platforms Buffer confirmed keep their state; the rest may or may not have gone out,
// so they're marked "unknown" with where to check, never re-sent automatically (that could post twice).
export async function settleInterrupted() {
  for (const { id } of await listProjects()) {
    let p;
    try {
      p = await loadProject(id);
    } catch {
      continue;
    }
    if (!(p.posts || []).some(x => x.status === "posting" && x.stage)) continue;
    await mutate(id, (q: Film) => {
      for (const x of q.posts || []) {
        if (x.status !== "posting" || !x.stage) continue;
        for (const k of x.platforms)
          if (x.results[k].state === "working" && !x.results[k].bufferId)
            x.results[k] = {
              state: "unknown",
              error: "Darkroom restarted while this was sending. Check Buffer's Sent tab before posting again.",
            };
        x.stage = null;
        const st = x.platforms.map(k => x.results[k].state);
        x.status = st.every((s: string) => s === "unknown" || s === "failed") ? "unknown" : "posting";
      }
    });
  }
}

// Ask Buffer how each platform's post is doing.
export async function refresh(projectId: string, postId: string) {
  const p = await loadProject(projectId),
    post = (p.posts || []).find(x => x.id === postId);
  if (!post) throw new HttpError(404, "No such post.");
  if (!["posting", "scheduled"].includes(post.status)) return p;
  for (const k of post.platforms) {
    const r = post.results[k];
    if (!r.bufferId || !["working", "scheduled"].includes(r.state)) continue;
    let b;
    try {
      b = await buffer.post(projectId, r.bufferId || "");
    } catch (e) {
      continue;
    }
    if (!b) continue;
    const s = String(b.status || "").toLowerCase();
    const next =
      s === "sent"
        ? { state: "done", url: b.externalLink || null }
        : s === "error"
          ? {
              state: "failed",
              error: (b.error && b.error.message) || "Buffer couldn't publish it. Open Buffer to see why.",
            }
          : s === "scheduled" || s === "draft"
            ? { state: "scheduled" }
            : { state: "working" };
    // Buffer asks for a retry: send it once more, by itself. Done once, so a real problem still ends in "failed".
    if (next.state === "failed" && !r.autoRetried && askedToRetry(next.error)) {
      await retryPlatform(projectId, postId, k, { auto: true });
      continue;
    }
    await settle(projectId, postId, (x: ProviderJson) => {
      x.results[k] = { ...x.results[k], ...next, bufferId: r.bufferId };
    });
  }
  return finish(projectId, postId);
}

// Runs every few minutes on the server, so scheduled posts finish (and their hosted copy is removed)
// even when Darkroom's page isn't open.
export async function sweep() {
  if (!ready()) return;
  for (const { id } of await listProjects()) {
    let p;
    try {
      p = await loadProject(id);
    } catch {
      continue;
    }
    for (const x of (p.posts || []).filter(y => y.status === "posting" || y.status === "scheduled")) {
      if (x.status === "scheduled" && x.scheduleAt && new Date(x.scheduleAt) > new Date()) continue;
      try {
        await refresh(id, x.id);
      } catch (e) {
        console.error("Couldn't check a post:", errorText(e));
      }
    }
  }
}
