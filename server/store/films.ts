// Films, their Edit timelines and their spend, in the database. A film keeps the exact document shape project.json had,
// so the film logic in services/projects.ts doesn't change; only where the document lives does.
// Each read remembers the revision it saw; saving that document is refused if someone else saved in between.
import { HttpError } from "../lib/http.js";
import { inTransaction, query, t } from "./db.js";

type Doc = { id: string; updatedAt?: string; [key: string]: unknown };
// Documents go in as JSON text: pg would turn a top-level array into a Postgres array rather than JSON.

const seen = new WeakMap<object, number>(); // document → the revision it was read at

export async function readFilmDoc(id: string): Promise<Doc | null> {
  const { rows } = await query<{ doc: Doc; rev: number }>(`SELECT doc, rev FROM ${await t("films")} WHERE id = $1`, [
    id,
  ]);
  if (!rows.length) return null;
  const doc = rows[0].doc;
  seen.set(doc, rows[0].rev);
  return doc;
}

export const filmExists = async (id: string) =>
  (await query(`SELECT 1 FROM ${await t("films")} WHERE id = $1`, [id])).rowCount === 1;

// Save a document read with readFilmDoc (or a new one built from it: `basedOn`), or a new film (refused if the id is
// taken).
export async function saveFilmDoc(doc: Doc, basedOn: object = doc) {
  const at = doc.updatedAt || new Date().toISOString();
  const rev = seen.get(basedOn);
  const films = await t("films");
  if (rev === undefined) {
    const r = await query(
      `INSERT INTO ${films} (id, doc, rev, updated_at) VALUES ($1, $2, 1, $3) ON CONFLICT (id) DO NOTHING`,
      [doc.id, JSON.stringify(doc), at],
    );
    if (r.rowCount !== 1) throw new HttpError(409, `A film called "${doc.id}" already exists.`);
    seen.set(doc, 1);
    return;
  }
  const r = await query(`UPDATE ${films} SET doc = $1, rev = rev + 1, updated_at = $2 WHERE id = $3 AND rev = $4`, [
    JSON.stringify(doc),
    at,
    doc.id,
    rev,
  ]);
  if (r.rowCount !== 1)
    throw new HttpError(
      409,
      "This film changed somewhere else while it was being saved. Refresh the page and try again.",
    );
  seen.set(doc, rev + 1);
}

// Put a whole film in, over whatever is there: bringing films in from files, and test seeding. Never page saves.
export async function replaceFilmDoc(doc: Doc) {
  await query(
    `INSERT INTO ${await t("films")} (id, doc, rev, updated_at) VALUES ($1, $2, 1, $3)
     ON CONFLICT (id) DO UPDATE SET doc = excluded.doc, rev = ${await t("films")}.rev + 1, updated_at = excluded.updated_at`,
    [doc.id, JSON.stringify(doc), doc.updatedAt || new Date().toISOString()],
  );
}

// Take a film's rows out of the database (its files stay on disk). Test seeding uses it today.
export async function removeFilmRows(id: string) {
  for (const [table, key] of [
    ["films", "id"],
    ["edits", "film"],
    ["edit_history", "film"],
    ["spend", "film"],
    ["generations", "film"],
    ["outcomes", "film"],
    ["plan_versions", "film"],
    ["prompt_edits", "film"],
    ["outside_copies", "film"],
    ["clip_cache", "film"],
  ])
    await query(`DELETE FROM ${await t(table)} WHERE ${key} = $1`, [id]);
}

export interface FilmListing {
  id: string;
  title: string;
  updatedAt: string;
  shots: number;
}

export async function listFilmRows(): Promise<FilmListing[]> {
  const { rows } = await query<FilmListing>(
    `SELECT id, doc->>'title' AS title, updated_at AS "updatedAt",
            CASE WHEN jsonb_typeof(doc->'shots') = 'array' THEN jsonb_array_length(doc->'shots') ELSE 0 END AS shots
     FROM ${await t("films")} ORDER BY updated_at DESC`,
  );
  return rows.map(r => ({ ...r, shots: Number(r.shots) }));
}

// ---------- the Edit step's timeline ----------
export async function readEditDoc<T>(film: string): Promise<T | null> {
  const { rows } = await query<{ doc: T }>(`SELECT doc FROM ${await t("edits")} WHERE film = $1`, [film]);
  return rows.length ? rows[0].doc : null;
}

export class EditConflictError extends HttpError {
  constructor(
    public currentRev: number | null,
    changedBy?: { by: "human" | "claude"; label: string } | null,
  ) {
    super(
      409,
      currentRev == null
        ? "This film has no Edit timeline yet."
        : changedBy
          ? `${changedBy.by === "claude" ? "Claude" : "You (another tab)"} changed the edit ("${changedBy.label}") since this was read. Reload before saving again.`
          : `The edit changed somewhere else since this was read (it's now at revision ${currentRev}). Read it again before writing.`,
    );
  }
}

// Writes the timeline and appends one labeled edit_history row, in one transaction, so the two can never drift.
// baseRev: the revision this write assumes — 0 for a film with no Edit timeline row yet (readEditDoc/loadTimeline
// return no `rev` in that case; always pass `t.rev ?? 0`, never null, since a real row's rev is never 0). Refused
// (EditConflictError) if someone else (the page's autosave, another MCP call) wrote in between, naming the
// revision actually there now so the caller can re-read and retry. Returns the revision this write became.
export async function writeEditDoc<T extends { rev?: number }>(
  film: string,
  doc: T,
  { baseRev, by, label }: { baseRev: number; by: "human" | "claude"; label: string },
): Promise<number> {
  return inTransaction(async () => {
    const edits = await t("edits");
    // Locks the row (if any) for the rest of this transaction, so two concurrent writers can't both compute the
    // same "next" revision: the second one simply waits here for the first to commit or roll back.
    const cur = await query<{ rev: number }>(`SELECT rev FROM ${edits} WHERE film = $1 FOR UPDATE`, [film]);
    const curRev = cur.rows.length ? cur.rows[0].rev : null;
    if ((curRev ?? 0) !== baseRev) {
      const changed =
        curRev != null
          ? (
              await query<{ by: "human" | "claude"; label: string }>(
                `SELECT by, label FROM ${await t("edit_history")} WHERE film = $1 AND rev = $2`,
                [film, curRev],
              )
            ).rows[0]
          : undefined;
      throw new EditConflictError(curRev, changed ?? null);
    }
    const rev = (curRev ?? 0) + 1;
    // doc.rev is set before it's ever stringified, so the stored doc and the row's own rev column never disagree —
    // a doc read back later must report the same revision this write became, not the one it started from.
    doc.rev = rev;
    const at = new Date().toISOString();
    if (curRev == null)
      await query(`INSERT INTO ${edits} (film, doc, rev, updated_at) VALUES ($1, $2, $3, $4)`, [
        film,
        JSON.stringify(doc),
        rev,
        at,
      ]);
    else
      await query(`UPDATE ${edits} SET doc = $1, rev = $2, updated_at = $3 WHERE film = $4`, [
        JSON.stringify(doc),
        rev,
        at,
        film,
      ]);
    await query(
      `INSERT INTO ${await t("edit_history")} (film, rev, by, label, doc, at) VALUES ($1, $2, $3, $4, $5, $6)`,
      [film, rev, by, label, JSON.stringify(doc), at],
    );
    return rev;
  });
}

// Put a whole timeline in, over whatever is there, with no history row: bringing films in from files (film-import.ts),
// the same exception replaceFilmDoc is for the film doc itself. Never a page save or an MCP edit.
export async function replaceEditDoc(film: string, doc: unknown) {
  const edits = await t("edits");
  await query(
    `INSERT INTO ${edits} (film, doc, rev, updated_at) VALUES ($1, $2, 1, $3)
     ON CONFLICT (film) DO UPDATE SET doc = excluded.doc, rev = ${edits}.rev + 1, updated_at = excluded.updated_at`,
    [film, JSON.stringify(doc), new Date().toISOString()],
  );
}

export interface EditHistoryEntry {
  id: number;
  rev: number;
  by: "human" | "claude";
  label: string;
  at: string;
}
// The last `limit` history entries, newest first, without the heavy doc snapshot (the history panel's list, and
// the "Show all" behind it).
export async function listEditHistory(film: string, limit: number): Promise<EditHistoryEntry[]> {
  const { rows } = await query<EditHistoryEntry>(
    `SELECT id, rev, by, label, at FROM ${await t("edit_history")} WHERE film = $1 ORDER BY id DESC LIMIT $2`,
    [film, limit],
  );
  return rows;
}
// One history entry's full snapshot, for Undo to restore.
export async function readEditHistoryDoc<T>(film: string, id: number): Promise<T | null> {
  const { rows } = await query<{ doc: T }>(`SELECT doc FROM ${await t("edit_history")} WHERE film = $1 AND id = $2`, [
    film,
    id,
  ]);
  return rows.length ? rows[0].doc : null;
}
// The same entry, with its label and who made it — what the Edit page's Undo/Redo need to both restore the
// content and say what they're restoring.
export async function readEditHistoryEntry<T>(
  film: string,
  id: number,
): Promise<{ doc: T; by: "human" | "claude"; label: string; at: string } | null> {
  const { rows } = await query<{ doc: T; by: "human" | "claude"; label: string; at: string }>(
    `SELECT doc, by, label, at FROM ${await t("edit_history")} WHERE film = $1 AND id = $2`,
    [film, id],
  );
  return rows.length ? rows[0] : null;
}

// ---------- clip cache (analyze_clip, computed once per source file and reused) ----------
export async function readClipCache<T = unknown>(
  film: string,
  file: string,
  kind: string,
): Promise<{ data: T; computedAt: string } | null> {
  const { rows } = await query<{ data: T; computed_at: string }>(
    `SELECT data, computed_at FROM ${await t("clip_cache")} WHERE film = $1 AND file = $2 AND kind = $3`,
    [film, file, kind],
  );
  return rows.length ? { data: rows[0].data, computedAt: rows[0].computed_at } : null;
}

export async function writeClipCache(film: string, file: string, kind: string, data: unknown): Promise<void> {
  const at = new Date().toISOString();
  await query(
    `INSERT INTO ${await t("clip_cache")} (film, file, kind, data, computed_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (film, file, kind) DO UPDATE SET data = excluded.data, computed_at = excluded.computed_at`,
    [film, file, kind, JSON.stringify(data), at],
  );
}

// ---------- spend ----------
export interface SpendLine {
  t: string;
  amount: number;
  note: string;
}

export async function addSpendLine(film: string, line: SpendLine) {
  await query(`INSERT INTO ${await t("spend")} (film, at, amount, note) VALUES ($1, $2, $3, $4)`, [
    film,
    line.t,
    line.amount,
    line.note,
  ]);
}

export async function spendLines(film: string): Promise<SpendLine[]> {
  const { rows } = await query<SpendLine>(
    `SELECT at AS t, amount, note FROM ${await t("spend")} WHERE film = $1 ORDER BY id`,
    [film],
  );
  return rows.map(r => ({ t: r.t, amount: Number(r.amount), note: r.note }));
}
