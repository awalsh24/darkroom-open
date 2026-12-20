// History brought into the records tables, for a film that was made before they existed:
//  - generations from the call logs (the calls table), joined to the picture or clip they made and to the spend line
//  - approvals from what is approved now
//  - plan versions from the git history of plan.json
// Every row is marked backfilled and keyed by its source, so a second run adds nothing, and nothing here is guessed
// silently: what could not be joined is counted and returned for the report. Nothing is read from or changed on disk.
import { execFileSync } from "node:child_process";
import { ROOT } from "../config.js";
import { query, t } from "../store/db.js";
import { readCallBody } from "../store/calls.js";
import { spendLines } from "../store/films.js";
import { insertGeneration, insertOutcome, insertPlanVersion } from "../store/records.js";
import { charById } from "../../shared/cast.js";
import { findTarget, loadProject } from "./projects.js";
import { recordKind } from "./records.js";
import type { Film } from "../../shared/types.js";

const IMAGE_CALL = /^(new|edit|zoom|copy) (loc|kf|end|sheet|prop) (.+)$/;
const CLIP_CALL = /^clip shot (.+)$/;
const SPEND_NEAR_MS = 120e3; // a spend line is written right after the call it paid for
const IMAGE_VERSION_BEFORE_MS = 5e3;
const IMAGE_VERSION_AFTER_MS = 60e3;
const CLIP_TAKE_NEAR_MS = 10 * 60e3;

interface CallRow {
  id: string;
  at: string;
  provider: string;
  model: string;
  purpose: string;
  seconds: number | null;
  error: string | null;
  body_key: string;
}
type Dated = { file: string; at?: string };
interface Spend {
  t: string;
  amount: number;
  note: string;
}

export interface BackfillReport {
  generations: number;
  withPicture: number;
  withCost: number;
  alreadyRecorded: number;
  approvals: number;
  planVersions: number;
  unmatchedCalls: string[]; // generations with no picture or clip joined: failed calls, or none near its time
  unmatchedSpend: Spend[]; // spend lines no call explains
}

const hasKey = async (table: "generations" | "outcomes", film: string, key: string) =>
  (await query(`SELECT 1 FROM ${await t(table)} WHERE film = $1 AND source_key = $2`, [film, key])).rows.length > 0;

// The versions (or takes) of the item a call made something for, to join by time.
function datedFor(p: Film, kind: string, itemId: string): Dated[] {
  try {
    if (kind === "clip") return p.shots.find(s => String(s.id) === itemId)?.clip.takes ?? [];
    if (kind === "prop") return (p.props || []).find(x => x.id === itemId)?.versions ?? [];
    if (kind === "sheet") return charById(p, itemId)?.versions ?? [];
    return findTarget(p, kind as "loc" | "kf" | "end", itemId).frame.versions;
  } catch {
    return []; // the item has since been removed from the film
  }
}

const shaToFile = async (film: string, sha: string): Promise<string | null> =>
  (
    await query<{ path: string }>(`SELECT path FROM ${await t("assets")} WHERE film = $1 AND sha256 = $2 LIMIT 1`, [
      film,
      sha,
    ])
  ).rows[0]?.path ?? null;

// Walk a log's body for pictures: [{ media, sha256 }] entries, in order, under `sent` or `received`.
const picturesIn = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap(x =>
        x && typeof x === "object" && typeof (x as { sha256?: unknown }).sha256 === "string"
          ? [(x as { sha256: string }).sha256]
          : [],
      )
    : [];
const textsIn = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap(x =>
        x && typeof x === "object" && typeof (x as { text?: unknown }).text === "string"
          ? [(x as { text: string }).text]
          : [],
      )
    : [];

function closest(list: Dated[], at: number, before: number, after: number, used: Set<string>): Dated | null {
  let best: Dated | null = null,
    bestGap = Infinity;
  for (const v of list) {
    if (!v.at || used.has(v.file)) continue;
    const gap = Date.parse(v.at) - at;
    if (gap < -before || gap > after) continue;
    if (Math.abs(gap) < bestGap) {
      best = v;
      bestGap = Math.abs(gap);
    }
  }
  return best;
}

export async function backfillHistory(
  filmId: string,
  { gitRoot = ROOT }: { gitRoot?: string | null } = {},
): Promise<BackfillReport> {
  const p = await loadProject(filmId);
  const report: BackfillReport = {
    generations: 0,
    withPicture: 0,
    withCost: 0,
    alreadyRecorded: 0,
    approvals: 0,
    planVersions: 0,
    unmatchedCalls: [],
    unmatchedSpend: [],
  };
  const spend = await spendLines(filmId);
  const spendUsed = new Set<number>();
  const claimed = new Set<string>(); // pictures and clips already joined to a call
  const live = (
    await query<{ kind: string; item_id: string; finished: string; output_file: string | null }>(
      `SELECT kind, item_id, finished, output_file FROM ${await t("generations")} WHERE film = $1 AND NOT backfilled`,
      [filmId],
    )
  ).rows;
  for (const g of live) if (g.output_file) claimed.add(g.output_file);

  const { rows: calls } = await query<CallRow>(
    `SELECT id, at, provider, model, purpose, seconds, error, body_key FROM ${await t("calls")} WHERE film = $1 ORDER BY at, id`,
    [filmId],
  );
  for (const c of calls) {
    const im = IMAGE_CALL.exec(c.purpose),
      clip = CLIP_CALL.exec(c.purpose);
    if (!im && !clip) continue;
    const mode = im ? im[1] : "new",
      itemId = im ? im[3] : clip![1],
      kind = im ? recordKind(im[2]) : "clip";
    const key = `call:${c.id}`;
    if (await hasKey("generations", filmId, key)) continue;
    const at = Date.parse(c.at);
    // Darkroom already recorded this one itself (the logs and the records both already exist).
    if (live.some(g => g.kind === kind && g.item_id === itemId && Math.abs(Date.parse(g.finished) - at) <= 60e3)) {
      report.alreadyRecorded++;
      continue;
    }
    const body = ((await readCallBody(c.body_key)).body ?? {}) as Record<string, unknown>;
    const prompt = clip ? String(body.input ?? "") : textsIn(body.sent).join("\n");
    const inputs = picturesIn(body.sent).map(sha256 => ({ role: "", label: "", sha256 }));

    // The picture or clip it made: by the hash of the reply, else by the time of the version or take.
    let outputFile: string | null = null,
      outputSha: string | null = null;
    if (!c.error) {
      for (const sha of picturesIn(body.received)) {
        const f = await shaToFile(filmId, sha);
        if (f) {
          outputFile = f;
          outputSha = sha;
          break;
        }
      }
      if (!outputFile) {
        const v = clip
          ? closest(datedFor(p, kind, itemId), at, CLIP_TAKE_NEAR_MS, CLIP_TAKE_NEAR_MS, claimed)
          : closest(datedFor(p, kind, itemId), at, IMAGE_VERSION_BEFORE_MS, IMAGE_VERSION_AFTER_MS, claimed);
        outputFile = v?.file ?? null;
      }
    }
    if (outputFile) claimed.add(outputFile);
    if (outputFile && !outputSha)
      outputSha =
        (
          await query<{ sha256: string }>(`SELECT sha256 FROM ${await t("assets")} WHERE film = $1 AND path = $2`, [
            filmId,
            outputFile,
          ])
        ).rows[0]?.sha256 ?? null;

    // Its spend line: the note Darkroom wrote for this call, nearest in time.
    const note = clip ? `clip shot ${itemId}` : `${mode} image ${im![2]} ${itemId}`;
    let cost = 0,
      pick = -1,
      gap = Infinity;
    spend.forEach((s, i) => {
      if (spendUsed.has(i) || !(s.note === note || s.note.startsWith(`${note} `))) return;
      const d = Math.abs(Date.parse(s.t) - at);
      if (d <= SPEND_NEAR_MS && d < gap) {
        pick = i;
        gap = d;
      }
    });
    if (pick >= 0) {
      spendUsed.add(pick);
      cost = spend[pick].amount;
    }

    const seconds = c.seconds ?? 0;
    await insertGeneration({
      film: filmId,
      kind,
      itemId,
      mode,
      prompt,
      provider: c.provider,
      model: c.model,
      params: {},
      inputs,
      cost,
      started: new Date(at - seconds * 1000).toISOString(),
      finished: c.at,
      seconds,
      error: c.error,
      outputFile,
      outputSha256: outputSha,
      mock: false,
      backfilled: true,
      sourceKey: key,
    });
    report.generations++;
    if (outputFile) report.withPicture++;
    else report.unmatchedCalls.push(key);
    if (pick >= 0) report.withCost++;
  }
  report.unmatchedSpend = spend.filter((_, i) => !spendUsed.has(i));

  report.approvals = await backfillApprovals(p);
  if (gitRoot) report.planVersions = await backfillPlanVersions(filmId, gitRoot);
  return report;
}

// What is approved now, as an approved outcome (the time is the item's last change: approximate, so no decision time).
async function backfillApprovals(p: Film): Promise<number> {
  const found: { itemKind: string; itemId: string; file: string; at: string }[] = [];
  const add = (itemKind: string, itemId: string, file: string | null, at: string) =>
    file && found.push({ itemKind, itemId, file, at: at || p.updatedAt || new Date(0).toISOString() });
  for (const l of p.locations || [])
    if (l.still?.status === "approved") add("still", l.id, l.still.file, l.still.lastChange);
  for (const s of p.shots || []) {
    if (s.frame?.status === "approved") add("kf", String(s.id), s.frame.file, s.frame.lastChange);
    if (s.end?.status === "approved") add("end", String(s.id), s.end.file, s.end.lastChange);
    if (s.clip?.status === "approved") add("clip", String(s.id), s.clip.file, s.clip.lastChange);
  }
  for (const c of [{ ...p.character, id: "main" }, ...(p.cast || [])])
    if (c.locked && c.sheet) add("sheet", String(c.id), c.sheet, p.updatedAt);
  for (const x of p.props || []) if (x.locked && x.sheet) add("prop", x.id, x.sheet, p.updatedAt);
  let n = 0;
  for (const f of found) {
    const key = `approved:${f.itemKind}:${f.itemId}:${f.file}`;
    if (await hasKey("outcomes", p.id, key)) continue;
    await insertOutcome({
      film: p.id,
      itemKind: f.itemKind,
      itemId: f.itemId,
      file: f.file,
      kind: "approved",
      mock: false,
      at: f.at,
      backfilled: true,
      sourceKey: key,
    });
    n++;
  }
  return n;
}

// Every commit that changed projects/<film>/plan.json, oldest first, with the plan as it was in that commit.
async function backfillPlanVersions(filmId: string, gitRoot: string): Promise<number> {
  const rel = `projects/${filmId}/plan.json`;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: gitRoot, maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
  let log: string;
  try {
    log = git("log", "--reverse", "--format=%H%x09%aI", "--", rel);
  } catch {
    return 0; // not a git checkout
  }
  let n = 0;
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha, when] = line.split("\t"),
      version = sha.slice(0, 12);
    const have = await query(
      `SELECT 1 FROM ${await t("plan_versions")} WHERE film = $1 AND version = $2 AND backfilled`,
      [filmId, version],
    );
    if (have.rows.length) continue;
    let plan: unknown;
    try {
      plan = JSON.parse(git("show", `${sha}:${rel}`));
    } catch {
      continue; // that commit's plan.json wasn't readable JSON
    }
    await insertPlanVersion(filmId, version, plan, "git", { at: new Date(when).toISOString() });
    n++;
  }
  return n;
}
