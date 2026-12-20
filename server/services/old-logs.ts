// The old call logs (one JSON file per call in projects/<film>/logs/ and logs/, from before the records tables), brought into the calls
// table and R2 and checked against their files: the body read back from R2 must equal the file's own content, with every
// picture in it replaced by its hash reference (the picture itself is in R2 under that hash). Each log gets an id made
// from its path, so importing again changes nothing. The files are only read; none is moved or removed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PATHS, ROOT } from "../config.js";
import { extractMedia, readCallBody, writeCall } from "../store/calls.js";
import { query, t } from "../store/db.js";

export interface Found {
  film: string | null;
  file: string;
}

// The two places an old call log lives: each film's own logs/ and the one global logs/ (also read by services/logs-trim.ts,
// which only ever reads these files to decide what's safe to remove, never to import them).
export function logFiles(films: string[], globalLogs: string): Found[] {
  const out: Found[] = [];
  const add = (film: string | null, dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs
      .readdirSync(dir)
      .filter(n => n.endsWith(".json"))
      .sort())
      out.push({ film, file: path.join(dir, f) });
  };
  for (const film of films) add(film, path.join(PATHS.projects, film, "logs"));
  add(null, globalLogs);
  return out;
}

// This file's deterministic call id, and the body it would import as — made from the file alone, so
// services/logs-trim.ts can ask "is this exact file already in the database?" without importing anything.
function logFileId(file: string) {
  const raw = fs.readFileSync(file);
  const rel = path.relative(ROOT, file);
  const sha256 = crypto.createHash("sha256").update(raw).digest("hex");
  const id = `log-${crypto.createHash("sha256").update(rel).digest("hex").slice(0, 24)}`;
  return { raw, rel, sha256, id };
}

// Read-only: true only when a calls row for this exact file exists and R2's copy of its body still matches the file
// byte for byte (the same check importOldLogs makes before counting a file as checked). Never writes anything, so it's
// safe to call on every file, every time, including ones nothing has imported yet.
export async function logFileVerified(file: string): Promise<boolean> {
  const { raw, rel, sha256, id } = logFileId(file);
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(raw.toString("utf8"));
  } catch {
    return false;
  }
  const { time, provider, model, purpose, seconds, error, ...rest } = entry;
  const body = { ...rest, importedFrom: { path: rel, sha256 } };
  const key = (await query<{ body_key: string }>(`SELECT body_key FROM ${await t("calls")} WHERE id = $1`, [id]))
    .rows[0]?.body_key;
  if (!key) return false;
  const back = await readCallBody(key).catch(() => null);
  return !!back && isDeepStrictEqual(back.body, await extractMedia(body));
}

export async function importOldLogs(
  films: string[],
  onProgress: (checked: number, total: number) => void = () => {},
  globalLogs: string = path.join(ROOT, "logs"),
) {
  const found = logFiles(films, globalLogs);
  let imported = 0,
    checked = 0;
  const problems: string[] = [];
  for (const { film, file } of found) {
    const { raw, rel, sha256, id } = logFileId(file);
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(raw.toString("utf8"));
    } catch {
      problems.push(`${rel}: not readable JSON`);
      continue;
    }
    const { time, provider, model, purpose, seconds, error, ...rest } = entry;
    const body = { ...rest, importedFrom: { path: rel, sha256 } };
    const keyOf = async () =>
      (await query<{ body_key: string }>(`SELECT body_key FROM ${await t("calls")} WHERE id = $1`, [id])).rows[0]
        ?.body_key;
    if (!(await keyOf())) {
      await writeCall(
        {
          film,
          at: String(time || fs.statSync(file).mtime.toISOString()),
          provider: String(provider || "call"),
          model: String(model || ""),
          purpose: String(purpose || ""),
          seconds: typeof seconds === "number" ? seconds : null,
          error: error ? String(error) : null,
          body,
        },
        id,
      );
      imported++;
    }
    const key = await keyOf();
    const back = key ? await readCallBody(key) : null;
    if (!back || !isDeepStrictEqual(back.body, await extractMedia(body)))
      problems.push(`${rel}: doesn't match its file`);
    else checked++;
    onProgress(checked, found.length);
  }
  return { files: found.length, imported, checked, problems };
}
