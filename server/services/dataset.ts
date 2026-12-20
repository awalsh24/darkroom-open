// Dataset export: every approved picture of a film or a style, each with its prompt as a caption
// beside it, and a manifest.jsonl line with where it came from and whether the terms allow training on it. Nothing here
// names a look or a model; the flag comes from the model list (lib/terms.ts).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { query, t } from "../store/db.js";
import { slug } from "../lib/fsx.js";
import { trainability } from "../lib/terms.js";
import { localCopy } from "./assets.js";

const PICTURE = /\.(png|jpe?g|webp)$/i;

export interface DatasetOptions {
  film?: string;
  style?: string;
  name?: string;
  outRoot: string;
  includeMock?: boolean;
}

interface Row {
  id: string;
  film: string;
  kind: string;
  item_id: string;
  mode: string;
  prompt: string;
  provider: string;
  model: string;
  plan_version: string | null;
  style: string | null;
  output_file: string;
  approvals: number;
  last_approved: string;
}

export async function buildDataset(o: DatasetOptions) {
  if (!o.film && !o.style) throw new Error("Say which pictures: --film <id> or --style <name>.");
  const name = slug(o.name || o.film || o.style || "");
  const dir = path.join(o.outRoot, `dataset-${name}`);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length)
    throw new Error(`${dir} already has files. Pick another --name, or move that folder first; nothing was written.`);

  const gens = await t("generations"),
    outs = await t("outcomes");
  // The latest approved/unapproved outcome decides: an approval he later undid doesn't count.
  const { rows } = await query<Row>(
    `WITH latest AS (
       SELECT DISTINCT ON (generation_id) generation_id, kind FROM ${outs}
       WHERE generation_id IS NOT NULL AND kind IN ('approved', 'unapproved')
       ORDER BY generation_id, at DESC, id DESC)
     SELECT g.id::text, g.film, g.kind, g.item_id, g.mode, g.prompt, g.provider, g.model, g.plan_version,
            g.style, g.output_file,
            (SELECT count(*)::int FROM ${outs} o WHERE o.generation_id = g.id AND o.kind = 'approved') AS approvals,
            (SELECT max(o.at) FROM ${outs} o WHERE o.generation_id = g.id AND o.kind = 'approved') AS last_approved
     FROM ${gens} g JOIN latest l ON l.generation_id = g.id AND l.kind = 'approved'
     WHERE g.error IS NULL AND g.kind <> 'clip' AND g.output_file IS NOT NULL
       AND ($1::text IS NULL OR g.film = $1) AND ($2::text IS NULL OR g.style = $2) AND ($3::boolean OR g.mock = false)
     ORDER BY g.film, g.id`,
    [o.film ?? null, o.style ?? null, !!o.includeMock],
  );

  const pictures = rows.filter(r => PICTURE.test(r.output_file));
  fs.mkdirSync(dir, { recursive: true });
  const manifest: string[] = [];
  const trainable = { no: 0, check: 0, yes: 0 };
  for (const r of pictures) {
    const src = await localCopy(r.film, r.output_file); // fetched back from R2 if the Mac no longer holds it
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(src)).digest("hex");
    const base = `${slug(r.film, 30)}-${r.id}`;
    const image = `${base}${path.extname(r.output_file).toLowerCase()}`;
    fs.copyFileSync(src, path.join(dir, image), fs.constants.COPYFILE_FICLONE); // shares disk blocks on APFS
    const caption = `${base}.txt`;
    fs.writeFileSync(path.join(dir, caption), r.prompt);
    const terms = trainability(r.provider, r.model);
    trainable[terms.trainable]++;
    manifest.push(
      JSON.stringify({
        image,
        caption,
        film: r.film,
        file: r.output_file,
        kind: r.kind,
        item: r.item_id,
        source: r.mode,
        provider: r.provider,
        model: r.model,
        style: r.style,
        plan_version: r.plan_version,
        sha256,
        approvals: r.approvals,
        last_approved: r.last_approved,
        trainable: terms.trainable,
        terms_note: terms.note,
      }),
    );
  }
  fs.writeFileSync(path.join(dir, "manifest.jsonl"), manifest.map(l => `${l}\n`).join(""));
  return { dir, images: pictures.length, trainable };
}
