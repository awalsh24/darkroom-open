// What was made and what was decided about it: generations (one row per model call that made a
// picture or clip), outcomes (approved, rejected, replaced...), plan versions and prompt edits. Nothing here names a look,
// a story or a film. Each write goes through query(), so inside a film save it joins that save's transaction.
import { query, t } from "./db.js";

export interface AttachedPicture {
  role: string;
  label: string;
  sha256: string;
}

export interface GenerationRow {
  film: string;
  kind: string;
  itemId: string;
  mode: string;
  fixText?: string | null;
  prompt: string;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  inputs: AttachedPicture[];
  planVersion?: string | null;
  style?: string | null;
  tier?: string | null;
  cost: number;
  started: string;
  finished: string;
  seconds: number;
  requestId?: string | null;
  error?: string | null;
  outputFile?: string | null;
  outputSha256?: string | null;
  mock: boolean;
  backfilled?: boolean;
  sourceKey?: string | null;
}

export async function insertGeneration(g: GenerationRow): Promise<string> {
  const r = await query<{ id: string }>(
    `INSERT INTO ${await t("generations")}
       (film, kind, item_id, mode, fix_text, prompt, provider, model, params, inputs, plan_version, style, tier, cost,
        started, finished, seconds, request_id, error, output_file, output_sha256, mock, backfilled, source_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
     RETURNING id`,
    [
      g.film,
      g.kind,
      g.itemId,
      g.mode,
      g.fixText ?? null,
      g.prompt,
      g.provider,
      g.model,
      JSON.stringify(g.params),
      JSON.stringify(g.inputs),
      g.planVersion ?? null,
      g.style ?? null,
      g.tier ?? null,
      g.cost,
      g.started,
      g.finished,
      g.seconds,
      g.requestId ?? null,
      g.error ?? null,
      g.outputFile ?? null,
      g.outputSha256 ?? null,
      g.mock,
      g.backfilled ?? false,
      g.sourceKey ?? null,
    ],
  );
  return r.rows[0].id;
}

// ---------- pictures made in the Gemini app ----------
export interface OutsideAttach {
  role: string;
  label: string;
  file: string | null;
  sha256: string;
}
export interface OutsideCopy {
  film: string;
  kind: string;
  itemId: string;
  fixText?: string | null;
  prompt: string;
  attach: OutsideAttach[];
  mock: boolean;
  at?: string;
}
export const OUTSIDE_WINDOW_MS = 24 * 3600e3;

// Copy prompt: an open outside generation, closed by the next upload on the same card.
export async function insertOutsideCopy(c: OutsideCopy) {
  await query(
    `INSERT INTO ${await t("outside_copies")} (film, kind, item_id, fix_text, prompt, attach, at, mock)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      c.film,
      c.kind,
      c.itemId,
      c.fixText ?? null,
      c.prompt,
      JSON.stringify(c.attach),
      c.at || new Date().toISOString(),
      c.mock,
    ],
  );
}

export interface UploadRecord {
  film: string;
  kind: string;
  itemId: string;
  planVersion?: string | null;
  style?: string | null;
  outputFile: string;
  outputSha256: string;
  mock: boolean;
}

// An upload on a card. With a copy of that card open within 24 h it is a gemini-app picture (that prompt and attach list,
// the time between the two); without one it is a plain upload. Every open copy of the card in the window is closed by it.
// His takes inside Gemini are unknown, and the row says so (params.takesKnown) instead of guessing.
export async function insertUploadGeneration(u: UploadRecord, now = new Date()) {
  const copies = await t("outside_copies");
  const { rows } = await query<{
    id: string;
    at: string;
    fix_text: string | null;
    prompt: string;
    attach: OutsideAttach[];
  }>(
    `SELECT id, at, fix_text, prompt, attach FROM ${copies}
     WHERE film = $1 AND kind = $2 AND item_id = $3 AND generation_id IS NULL AND at >= $4
     ORDER BY at DESC, id DESC`,
    [u.film, u.kind, u.itemId, new Date(now.getTime() - OUTSIDE_WINDOW_MS).toISOString()],
  );
  const last = rows[0],
    finished = now.toISOString();
  const id = await insertGeneration({
    film: u.film,
    kind: u.kind,
    itemId: u.itemId,
    mode: last ? "gemini-app" : "upload",
    fixText: last?.fix_text ?? null,
    prompt: last?.prompt ?? "",
    provider: last ? "gemini-app" : "upload",
    model: "unknown",
    params: { takesKnown: false },
    inputs: (last?.attach ?? []).map(a => ({ role: a.role, label: a.label, sha256: a.sha256 })),
    planVersion: u.planVersion,
    style: u.style,
    cost: 0,
    started: last ? last.at : finished,
    finished,
    seconds: last ? Math.max(0, (now.getTime() - Date.parse(last.at)) / 1000) : 0,
    outputFile: u.outputFile,
    outputSha256: u.outputSha256,
    mock: u.mock,
  });
  if (rows.length)
    await query(`UPDATE ${copies} SET generation_id = $1 WHERE id = ANY($2::bigint[])`, [id, rows.map(r => r.id)]);
}

export const OUTCOME_KINDS = [
  "approved",
  "unapproved",
  "rejected",
  "replaced",
  "small-fixed",
  "restored",
  "take-chosen",
  "cleared",
  "unrejected",
  "kept",
  "cut",
] as const;
export type OutcomeKind = (typeof OUTCOME_KINDS)[number];

export interface OutcomeRow {
  film: string;
  itemKind: string;
  itemId: string;
  file: string | null;
  kind: OutcomeKind;
  reason?: string | null;
  note?: string | null;
  mock: boolean;
  at?: string;
  backfilled?: boolean; // brought in from history: its time is approximate, so no decision time
  sourceKey?: string | null;
}

// ms_since_ready: from when the generation that made this file finished to now (null for a picture Darkroom didn't make).
export async function insertOutcome(o: OutcomeRow) {
  const at = o.at || new Date().toISOString();
  const { rows } = o.file
    ? await query<{ id: string; finished: string }>(
        `SELECT id, finished FROM ${await t("generations")}
         WHERE film = $1 AND output_file = $2 AND error IS NULL ORDER BY id DESC LIMIT 1`,
        [o.film, o.file],
      )
    : { rows: [] };
  const made = rows[0];
  const ms = made && !o.backfilled ? Math.max(0, Date.parse(at) - Date.parse(made.finished)) : null;
  await query(
    `INSERT INTO ${await t("outcomes")} (generation_id, film, item_kind, item_id, file, kind, reason, note, at, ms_since_ready, mock, backfilled, source_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      made?.id ?? null,
      o.film,
      o.itemKind,
      o.itemId,
      o.file,
      o.kind,
      o.reason ?? null,
      o.note ?? null,
      at,
      ms,
      o.mock,
      o.backfilled ?? false,
      o.sourceKey ?? null,
    ],
  );
}

// ---------- plan versions and prompt edits ----------
export async function insertPlanVersion(
  film: string,
  version: string,
  plan: unknown,
  source = "load",
  history: { at: string } | null = null, // set when brought in from git: its commit time, marked backfilled
) {
  await query(
    `INSERT INTO ${await t("plan_versions")} (film, version, at, source, plan, backfilled) VALUES ($1,$2,$3,$4,$5,$6)`,
    [film, version, history?.at ?? new Date().toISOString(), source, JSON.stringify(plan), !!history],
  );
}

export interface PromptEdit {
  film: string;
  itemKind: string;
  itemId: string;
  field: string;
  before: string;
  after: string;
  by: "human" | "plan";
  hadResult: boolean;
  planVersion?: string | null;
  mock?: boolean;
}

export const EDIT_MERGE_MS = 2 * 60 * 1000;

// Page saves arrive every 600 ms while he types: a run of saves to one field within 2 minutes is one edit (the first
// "before", the last "after"). A plan's change is always its own row.
export async function insertPromptEdit(e: PromptEdit, now = new Date()) {
  const edits = await t("prompt_edits"),
    at = now.toISOString();
  if (e.by === "human") {
    const { rows } = await query<{ id: string; at: string }>(
      `SELECT id, at FROM ${edits} WHERE film = $1 AND item_kind = $2 AND item_id = $3 AND field = $4 AND by = 'human'
       ORDER BY id DESC LIMIT 1`,
      [e.film, e.itemKind, e.itemId, e.field],
    );
    if (rows.length && now.getTime() - Date.parse(rows[0].at) < EDIT_MERGE_MS) {
      await query(`UPDATE ${edits} SET after = $1, at = $2 WHERE id = $3`, [e.after, at, rows[0].id]);
      return;
    }
  }
  await query(
    `INSERT INTO ${edits} (film, item_kind, item_id, field, before, after, by, at, first_at, had_result, plan_version, mock)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11)`,
    [e.film, e.itemKind, e.itemId, e.field, e.before, e.after, e.by, at, e.hadResult, e.planVersion ?? null, !!e.mock],
  );
}

// ---------- reading ----------
type Row = Record<string, unknown>;
const list = async (table: string, film: string): Promise<Row[]> =>
  (await query(`SELECT * FROM ${await t(table)} WHERE film = $1 ORDER BY id`, [film])).rows;
export const listGenerations = (film: string) => list("generations", film);
export const listOutcomes = (film: string) => list("outcomes", film);
export const listPlanVersions = (film: string) => list("plan_versions", film);
export const listOutsideCopies = (film: string) => list("outside_copies", film);
export const listPromptEdits = (film: string) => list("prompt_edits", film);
