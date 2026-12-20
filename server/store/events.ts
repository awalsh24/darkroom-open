// Product events: one row per thing the page reported. Test mode is flagged, so stats leave it out.
import { query, t } from "./db.js";
import { EVENT_LIMITS, type PageEvent } from "../../shared/events.js";

export const MAX_BATCH = EVENT_LIMITS.batch;

// One insert for the whole batch, so a batch is stored whole or not at all.
export async function insertEvents(events: PageEvent[], mock: boolean) {
  if (!events.length) return;
  const COLS = 11;
  const values = events.map((_, i) => `(${Array.from({ length: COLS }, (__, j) => `$${i * COLS + j + 1}`).join(",")})`);
  const params = events.flatMap(e => [
    e.session,
    e.at,
    e.name,
    e.film,
    e.step,
    e.shot,
    e.kind,
    e.label,
    e.data ? JSON.stringify(e.data) : null,
    e.build,
    mock,
  ]);
  await query(
    `INSERT INTO ${await t("events")} (session, at, name, film, step, shot, kind, label, data, build, mock)
     VALUES ${values.join(",")}`,
    params,
  );
}

// A film's events in the order they happened (film null: events from a page with no film open).
export async function listEvents(film: string | null) {
  const { rows } = await query(
    `SELECT * FROM ${await t("events")} WHERE film IS NOT DISTINCT FROM $1 ORDER BY at, id`,
    [film],
  );
  return rows;
}
