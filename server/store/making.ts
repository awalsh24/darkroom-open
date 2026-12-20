// Making stats and read-only questions. Plain tables over what the generation and outcome records already recorded:
// no scores and no judgments. Test-mode rows are left out unless asked for. Nothing here names a look, a story or a film.
import { query, t, readOnlyRows } from "./db.js";
import {
  backTracks,
  commonPaths,
  deadClicks,
  rageClicks,
  timeToFirstAction,
  type SignalEvent,
} from "../../shared/signals.js";

export const MAX_ROWS = 500;
const MAX_EVENTS = 50_000;
const SHOWN = 50;
const IN_APP = `g.mode NOT IN ('upload', 'gemini-app')`; // made by Darkroom's own providers

export interface MakingOptions {
  film?: string | null;
  days?: number | null; // only the last this-many days
  includeMock?: boolean;
}

const rate = (made: number, approved: number) => (made ? approved / made : null);

// $1 film, $2 earliest time (ISO), $3 include test mode. `when` is the column that dates the row.
const where = (alias: string, when: string, film = "film") =>
  `($1::text IS NULL OR ${alias}.${film} = $1) AND ($2::text IS NULL OR ${alias}.${when} >= $2) AND ($3::boolean OR ${alias}.mock = false)`;

// The latest approved/unapproved outcome per generation: an approval he later undid doesn't count.
const LATEST = async () => `
  SELECT DISTINCT ON (generation_id) generation_id, kind FROM ${await t("outcomes")}
  WHERE generation_id IS NOT NULL AND kind IN ('approved', 'unapproved')
  ORDER BY generation_id, at DESC, id DESC`;

// The latest kept/cut outcome per clip generation (written at render time, editor.ts): a clip can be kept, then cut
// on a later render, or the other way round, so only the newest reading of the edit counts.
const KEPT_LATEST = async () => `
  SELECT DISTINCT ON (generation_id) generation_id, kind FROM ${await t("outcomes")}
  WHERE generation_id IS NOT NULL AND kind IN ('kept', 'cut')
  ORDER BY generation_id, at DESC, id DESC`;

export async function makingStats(o: MakingOptions = {}) {
  const since = o.days ? new Date(Date.now() - o.days * 864e5).toISOString() : null;
  const p = [o.film ?? null, since, !!o.includeMock];
  const gens = await t("generations"),
    outs = await t("outcomes"),
    edits = await t("prompt_edits"),
    evs = await t("events"),
    films = await t("films");
  const latest = await LATEST();
  const keptLatest = await KEPT_LATEST();
  const q = async <R extends Record<string, unknown>>(sql: string) => (await query<R>(sql, p)).rows;

  const approvalRows = await q<{
    provider: string;
    model: string;
    tier: string | null;
    kind: string;
    made: number;
    approved: number;
  }>(
    `WITH latest AS (${latest})
     SELECT g.provider, g.model, g.tier, g.kind, count(*)::int AS made,
            (count(*) FILTER (WHERE l.kind = 'approved'))::int AS approved
     FROM ${gens} g LEFT JOIN latest l ON l.generation_id = g.id
     WHERE g.error IS NULL AND ${IN_APP} AND ${where("g", "finished")}
     GROUP BY g.provider, g.model, g.tier, g.kind ORDER BY made DESC, g.model, g.kind`,
  );
  const takesRows = await q<{ kind: string; shots: number; takes: number }>(
    `WITH latest AS (${latest}),
     items AS (SELECT DISTINCT g.film, g.kind, g.item_id FROM ${gens} g JOIN latest l ON l.generation_id = g.id AND l.kind = 'approved'
               WHERE ${where("g", "finished")})
     SELECT i.kind, count(DISTINCT i.item_id || '/' || i.film)::int AS shots, count(g.id)::int AS takes
     FROM items i JOIN ${gens} g ON g.film = i.film AND g.kind = i.kind AND g.item_id = i.item_id
       AND g.error IS NULL AND ${IN_APP} AND ($3::boolean OR g.mock = false)
     GROUP BY i.kind ORDER BY i.kind`,
  );
  const [clips] = await q<{ cost: number | null; seconds: number | null }>(
    `WITH latest AS (${latest})
     SELECT (SELECT sum(g.cost) FROM ${gens} g WHERE g.kind = 'clip' AND g.error IS NULL AND ${IN_APP} AND ${where("g", "finished")}) AS cost,
            (SELECT sum(NULLIF(g.params->>'duration', '')::float8) FROM ${gens} g JOIN latest l ON l.generation_id = g.id AND l.kind = 'approved'
             WHERE g.kind = 'clip' AND ${where("g", "finished")}) AS seconds`,
  );
  // Cost per second that survived the cut: every clip generation whose latest render says it's still in the edit,
  // over the exported film's own length (not the sum of clips' trimmed seconds — a transition or a still can make
  // those differ). Across every film in scope when no one film is picked.
  const [survived] = await q<{ cost: number | null; seconds: number | null }>(
    `WITH keptLatest AS (${keptLatest})
     SELECT (SELECT sum(g.cost) FROM ${gens} g JOIN keptLatest l ON l.generation_id = g.id AND l.kind = 'kept'
             WHERE g.kind = 'clip' AND g.error IS NULL AND ${where("g", "finished")}) AS cost,
            (SELECT sum((f.doc->'final'->>'seconds')::float8) FROM ${films} f
             WHERE f.doc->'final' IS NOT NULL
               AND ($1::text IS NULL OR f.id = $1)
               AND ($2::text IS NULL OR f.doc->'final'->>'at' >= $2)) AS seconds`,
  );
  const sources = await q<{ source: string; n: number }>(
    `SELECT CASE g.mode WHEN 'gemini-app' THEN 'gemini-app' WHEN 'upload' THEN 'upload' ELSE 'in-app' END AS source, count(*)::int AS n
     FROM ${gens} g WHERE g.error IS NULL AND ${where("g", "finished")} GROUP BY 1 ORDER BY 1`,
  );
  const rejectReasons = await q<{ kind: string; reason: string; n: number }>(
    `SELECT o.item_kind AS kind, COALESCE(NULLIF(o.reason, ''), '(none given)') AS reason, count(*)::int AS n
     FROM ${outs} o WHERE o.kind = 'rejected' AND ${where("o", "at")} GROUP BY 1, 2 ORDER BY n DESC, kind, reason`,
  );
  // Rewrite rate: items whose prompt changed after their first result, over items that have a result.
  const [{ n: withResult }] = await q<{ n: number }>(
    `SELECT count(DISTINCT g.film || '/' || g.kind || '/' || g.item_id)::int AS n FROM ${gens} g
     WHERE g.error IS NULL AND ${where("g", "finished")}`,
  );
  const editedRows = await q<{ by: string; edited: number }>(
    `SELECT e.by, count(DISTINCT e.film || '/' || e.item_kind || '/' || e.item_id)::int AS edited
     FROM ${edits} e WHERE e.had_result AND ${where("e", "at")} GROUP BY e.by`,
  );
  const rewrite = ["human", "plan"].map(by => {
    const edited = editedRows.find(r => r.by === by)?.edited ?? 0;
    return { by, edited, withResult, rate: rate(withResult, edited) };
  });
  const timePerStep = await q<{ step: string; seconds: number; views: number }>(
    `SELECT e.step, COALESCE(sum((e.data->>'seconds')::float8) FILTER (WHERE e.name = 'step_left'), 0) AS seconds,
            (count(*) FILTER (WHERE e.name = 'step_viewed'))::int AS views
     FROM ${evs} e WHERE e.step IS NOT NULL AND e.name IN ('step_left', 'step_viewed') AND ${where("e", "at")}
     GROUP BY e.step ORDER BY seconds DESC, e.step`,
  );

  // Derived signals: read from the events when asked, never stored.
  const events = await q<SignalEvent & Record<string, unknown>>(
    `SELECT e.session, e.at, e.name, e.film, e.step, e.shot, e.label FROM ${evs} e
     WHERE ${where("e", "at")} ORDER BY e.at, e.id LIMIT ${MAX_EVENTS}`,
  );
  const records = await q<{ film: string | null; at: string }>(
    `SELECT o.film, o.at FROM ${outs} o WHERE ${where("o", "at")}
     UNION ALL SELECT e.film, e.at FROM ${edits} e WHERE ${where("e", "at")}`,
  );
  const dead = new Map<string, { step: string | null; label: string; count: number }>();
  for (const d of deadClicks(events, records)) {
    const key = `${d.step}\u0000${d.label}`;
    dead.set(key, { step: d.step, label: d.label, count: (dead.get(key)?.count ?? 0) + 1 });
  }
  const recent = <T extends { at: string }>(xs: T[]) => xs.slice(-SHOWN).reverse();

  return {
    approval: approvalRows.map(r => ({ ...r, rate: rate(r.made, r.approved) })),
    takes: takesRows.map(r => ({ kind: r.kind, shots: r.shots, takesPerShot: r.shots ? r.takes / r.shots : null })),
    costPerApprovedSecond: clips?.seconds ? Number(clips.cost ?? 0) / Number(clips.seconds) : null,
    costPerSurvivingSecond: survived?.seconds ? Number(survived.cost ?? 0) / Number(survived.seconds) : null,
    sources,
    rejectReasons,
    rewrite,
    timePerStep,
    signals: {
      rageClicks: recent(rageClicks(events)),
      deadClicks: [...dead.values()].sort((a, b) => b.count - a.count).slice(0, SHOWN),
      backTracks: recent(backTracks(events)),
      firstAction: timeToFirstAction(events),
      paths: commonPaths(events),
    },
  };
}

export type MakingStats = Awaited<ReturnType<typeof makingStats>>;

// query_data: one SELECT (or WITH ... SELECT), run read-only, capped. The database refuses writes in a read-only
// transaction too; the text check just gives a plain message first.
export async function readOnlyQuery(sql: string) {
  const text = String(sql ?? "")
    .trim()
    .replace(/;\s*$/, "");
  if (!text) throw new Error("Give one SELECT query.");
  if (text.includes(";")) throw new Error("One statement only: no semicolons inside the query.");
  if (!/^(select|with)\b/i.test(text)) throw new Error("Only SELECT queries are allowed (or WITH ... SELECT).");
  try {
    return await readOnlyRows(text, MAX_ROWS);
  } catch (e) {
    throw new Error(`That query failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
