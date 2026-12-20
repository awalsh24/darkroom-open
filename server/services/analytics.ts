// Everything that looks across films: the Films library, the Schedule, and Analytics.
// Stats come from Buffer once a day per post; each fetch is also kept as a daily snapshot on the post,
// because Buffer's free plan only keeps 30 days and the history here should never expire.
import { errorText } from "../lib/errors.js";
import type { ProviderJson } from "../lib/types.js";
import type { Film, Shot } from "../../shared/types.js";
import { listProjects, loadProject, mutate, assetPath } from "./projects.js";
import * as buffer from "../providers/buffer.js";
import { tagsFor } from "./publish.js";
import { videoSeconds } from "../lib/media.js";

import { STEP_NAMES } from "../../shared/steps.js";
const live = (x: ProviderJson) => ["done", "partial", "scheduled", "posting"].includes(x.status);
const firstFrame = (p: Film) =>
  (p.shots.find((s: Shot) => s.frame && s.frame.file) || {}).frame?.file ||
  (p.locations.find(l => l.still.file) || {}).still?.file ||
  null;

async function each(fn: ProviderJson) {
  const out = [];
  for (const { id } of await listProjects()) {
    try {
      out.push(fn(await loadProject(id)));
    } catch {
      /* unreadable project: skip it */
    }
  }
  return out;
}

// ---------- Films ----------
export async function films() {
  return {
    films: (
      await each((p: Film) => {
        const posts = (p.posts || []).filter(live);
        const posted = posts.filter(x => x.status === "done" || x.status === "partial");
        const moving = p.shots.filter((s: Shot) => s.tier !== "still");
        return {
          id: p.id,
          title: p.title,
          format: p.format,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          thumb: firstFrame(p),
          shots: p.shots.length,
          framesApproved: p.shots.filter((s: Shot) => s.frame.status === "approved").length,
          clips: moving.length,
          clipsApproved: moving.filter((s: Shot) => s.clip.status === "approved").length,
          step: Math.min(p.ui.step || 0, STEP_NAMES.length - 1),
          stepName: STEP_NAMES[Math.min(p.ui.step || 0, STEP_NAMES.length - 1)],
          spent: p.spent,
          postedAt: posted.length ? posted[posted.length - 1].at : null,
          scheduledAt: (posts.find(x => x.status === "scheduled") || {}).scheduleAt || null,
        };
      })
    ).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
  };
}

// ---------- Schedule ----------
export async function schedule() {
  const posts: ProviderJson[] = [];
  await each((p: Film) =>
    (p.posts || []).filter(live).forEach(x =>
      posts.push({
        projectId: p.id,
        title: p.title,
        thumb: firstFrame(p),
        id: x.id,
        when: x.scheduleAt || x.at,
        status: x.status,
        platforms: x.platforms,
        results: Object.fromEntries(
          x.platforms.map(k => [k, { state: x.results[k].state, url: x.results[k].url || null }]),
        ),
      }),
    ),
  );
  return { posts: posts.sort((a, b) => String(a.when).localeCompare(String(b.when))) };
}

// ---------- Analytics ----------
const lengthCache = new Map();
function lengthOf(p: Film, x: ProviderJson) {
  if (x.tags && x.tags.seconds) return x.tags.seconds;
  if (!lengthCache.has(x.file)) lengthCache.set(x.file, videoSeconds(assetPath(p.id, x.file)));
  return lengthCache.get(x.file) || p.shots.reduce((a, s: Shot) => a + (+s.dur || 0), 0);
}

export async function analytics() {
  const rows: ProviderJson[] = [];
  await each((p: Film) =>
    (p.posts || [])
      .filter(x => x.status === "done" || x.status === "partial")
      .forEach(x => {
        const tags = { ...tagsFor(p), ...(x.tags || {}) };
        rows.push({
          projectId: p.id,
          postId: x.id,
          title: p.title,
          thumb: firstFrame(p),
          at: x.at,
          cost: p.spent,
          seconds: lengthOf(p, x),
          hook: tags.hook,
          song: tags.song,
          shots: tags.shots,
          format: tags.format,
          platforms: Object.fromEntries(
            x.platforms
              .filter(k => x.results[k].state === "done")
              .map(k => {
                const r = x.results[k];
                return [
                  k,
                  {
                    url: r.url || null,
                    metrics: r.metrics || null,
                    metricsAt: r.metricsAt || null,
                    history: r.history || [],
                  },
                ];
              }),
          ),
        });
      }),
  );
  return { posts: rows.sort((a, b) => String(b.at).localeCompare(String(a.at))), lastFetch };
}

// ---------- fetching stats ----------
let lastFetch: string | null = null;
const STALE_MS = 6 * 3600e3; // Buffer refreshes about daily; checking every 6 hours catches each update
export async function refreshMetrics({ force = false } = {}) {
  if (!buffer.ready()) return { updated: 0 };
  let updated = 0;
  for (const { id } of await listProjects()) {
    let p;
    try {
      p = await loadProject(id);
    } catch {
      continue;
    }
    for (const x of (p.posts || []).filter(y => y.status === "done" || y.status === "partial")) {
      if (Date.now() - Date.parse(x.at) > 365 * 864e5) continue; // a year on, the numbers have settled
      for (const k of x.platforms) {
        const r = x.results[k];
        if (r.state !== "done" || !r.bufferId) continue;
        if (!force && r.metricsCheckedAt && Date.now() - Date.parse(r.metricsCheckedAt) < STALE_MS) continue;
        let m;
        try {
          m = await buffer.postMetrics(id, r.bufferId || "");
        } catch (e) {
          console.error("Couldn't fetch stats:", errorText(e));
          continue;
        }
        if (!m) continue;
        await mutate(
          id,
          (q: Film) => {
            const rr: ProviderJson = (q.posts || []).find(y => y.id === x.id)?.results[k];
            if (!rr) return;
            rr.metricsCheckedAt = new Date().toISOString();
            if (m.externalLink && !rr.url) rr.url = m.externalLink;
            if (!Object.keys(m.metrics).length) return; // not reported yet (new posts take about a day)
            rr.metrics = m.metrics;
            rr.metricsAt = m.updatedAt || rr.metricsCheckedAt;
            const day = rr.metricsAt.slice(0, 10),
              h = rr.history || [];
            const last = h[h.length - 1];
            if (last && last.d === day) last.m = m.metrics;
            else h.push({ d: day, m: m.metrics });
            rr.history = h;
          },
          { touch: false },
        ); // a stats refresh, not an edit: "last edited" shouldn't move
        updated++;
      }
    }
  }
  lastFetch = new Date().toISOString();
  return { updated, lastFetch };
}
