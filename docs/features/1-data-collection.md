# Feature 1: Data collection

Approved Nov 16, 2026. The user's answers (Nov 16) are folded in:
local database + cloud backup · film state moves into the database now · an explicit Reject button · stats under
Analytics as Posts | Making.

## Context: the problem, and what the evidence says today

Darkroom measures almost nothing about how films get made. The only records are spend lines (`ledger.jsonl`), one JSON
file per model call (`logs/`), and each picture's version list. None of them say what the user approved, rejected or why.
Film media lives only on this Mac (about 5.5 GB across 9 films, about $92 spent), with no off-Mac copy.

Things I checked that change the brief:

1. **The "about 20% of prompts need major rewrites" figure can't be found where we'd expect it.** Comparing each film's
   live prompts with what its plans said (`planSnapshot`) across kneel, last-hand, the-other-world, the-shroud and
   untitled-film-2: the user edited **2 of 362** planned prompts and motions inside the app. So rewrites happen elsewhere:
   - asking Claude for a new plan, which overwrites `plan.json` and keeps no older versions
   - Small fix: 41 "Fix:" versions across these films
   - redoing a picture in the Gemini app and uploading it (kneel: 66 uploaded pictures vs 59 generated)

   **The design must therefore record plan versions and uploads, not only edits in the app.**
2. **Most pictures don't pass through Darkroom's generator.** The user's default is the Gemini app (playbook §11): Copy
   prompt, then upload. A record of API generations alone would miss about half of the pictures. Copy prompt and
   the upload that follows have to be linked.
3. **There's no reject action today.** Rejection is implied by regenerating. The user chose an explicit Reject button.
4. **Training on these outputs is blocked or unclear for nearly every current source** (terms report below). The dataset
   export is still worth building. The style model the brief has in mind can't train on most of today's frames.

## What gets built

### A. One store: SQLite, with media on disk mirrored offsite
- **Database:** `node:sqlite` (built into Node 22.13; no new dependency), one file at
  `<projects>/_data/darkroom.db` in WAL mode, so the MCP process can read while the server writes.
  - Tests already point `DARKROOM_PROJECTS` at a throwaway folder, so they get their own database for free.
  - All access goes through one module, `server/store/`, with a small interface (films, generations, events, plans).
    When the server arrives, Postgres replaces SQLite behind the same interface.
- **Media:** stays under `projects/<film>/assets/`. Every file is added to an `assets` table: path, sha256, bytes, film,
  first seen.
- **Offsite backup:** Cloudflare R2. R2 over Backblaze B2 because egress is free, there's a 10 GB free tier and it
  speaks the S3 API (which keeps a server move simple). About $0.00–0.10 a month at today's size.
  - Every hour, the backup uploads only new files, by hash, and a database snapshot taken with `VACUUM INTO`.
  - It keeps 30 days of snapshots.
  - A restore drill rebuilds a film from R2 into `/tmp` and compares hashes.

### B. Film state moves into the database (the user's call)
- Table `films (id, doc JSON, rev, updated_at)` keeps the same `Film` document shape. `projects.ts` keeps its API
  (`loadProject`, `mutate`, `listProjects`, `createProject`, `write`); only the read/write layer underneath changes.
  - This avoids rewriting 784 lines of film logic.
  - `json_extract` makes fields queryable.
  - Splitting shots into their own tables can wait for the server move.
- These move too:
  - `edit.json` becomes `edits (film, doc, rev)`.
  - `ledger.jsonl` becomes spend rows on the generation records (section C).
  - `plan.json` stays a file, because the MCP publishes it and the user loads it from the banner. Every publish and
    every Load also writes a `plan_versions` row with the full plan.
  - `draft.json` stays a file.
- The `rev` column guards writes, on top of the in-process lock in `projects.ts` (`locked`). A write with a stale
  `rev` is refused, never merged silently.
- The direct readers of `project.json` switch to the store:
  - `mcp/draft.ts` `rawProject`
  - `test/support/sandbox.js` `film()`
  - `e2e/seed.ts` `film` / `writeFilm`
  - `tools/sample-film.ts`, `tools/lint-plan.mjs` and `tools/plan_io.py` (those three read an exported copy)
- `npm run films:export` writes any film back out as `project.json`. It serves as the rollback path, and Claude or
  the user can read a film as plain JSON with it.

### C. Generation records: one funnel, so none can be missed
All three places that spend money (`images.ts:208` frames, `images.ts:491` sheets, `video.ts:187` clips) call one
`recordGeneration()` that replaces `addSpend`. **A test fails if `addSpend` is called anywhere else**, so a new
generator can't skip the record. Each row holds:
- **What:** film, kind (still, kf, end, sheet, prop, clip), item id, mode (new, edit/small fix + the fix text, zoom,
  copy, upload, gemini-app)
- **Inputs:** final prompt as sent, provider, model, parameters (duration, resolution, aspect), every attached picture
  with its role, label and sha256, plan version, style name, tier
- **Run:** cost, started, finished, seconds taken, provider request id, error if it failed, output file + sha256,
  mock flag (test mode is recorded but left out of every stat)

### D. Outcomes, including the new Reject button
- Table `outcomes (generation_id, kind, reason, note, at, ms_since_ready)`. Kinds:
  - approved / unapproved
  - rejected (button)
  - replaced (regenerate, new take or small fix on an unapproved result, which counts as an implicit reject)
  - small-fixed
  - restored
  - take chosen (with "take k of N")
  - cleared
  - **kept / cut in the final edit**, plus trimmed seconds, read from the edit at render time. This is a record only;
    nothing suggests a cut.
- **Reject button:** `✕ Reject` on picture and clip cards that are in review.
  - Clicking it marks the result rejected, immediately, with no dialog.
  - A row of optional reason chips then appears in its place: Layout · Character off-model · Style · Camera ·
    Motion (clips only) · Other (with a short note).
  - One click saves a reason; ignoring the chips is fine and blocks nothing.
  - The chip list is generic and lives in `shared/` (no look or film named, so `test/layers.test.js` stays green).
  - The playbook's button list gets `✕ Reject`.
- **Decision time** = when he decided minus when the result came back (and when he first saw it, from the product
  events in section F).

### E. Prompt edits and plan versions (the real rewrite rate)
- **Prompt edits:** `saveFromPage` (`projects.ts:415`) compares the incoming prompt fields with the stored ones.
  - Page saves come every 600 ms while he types, so a run of saves to one field within 2 minutes merges into one edit
    (the first "before", the last "after").
  - Each edit is stored with `by: aidan`.
- **Plan versions:** every Load stores the plan, and each plan prompt is compared with the version before it.
  - Each changed prompt is stored with `by: plan`, along with whether that item already had a generated or uploaded
    result.
- **Rewrite rate** = items whose prompt changed after their first result ÷ items with a result. This answers the
  "20%" question for real.

### F. Pictures from the Gemini app
- **Copy prompt** (and Copy for Gemini) records an open "outside generation": exact prompt, the attachment list, card,
  time.
- The next upload on the same card within 24 h closes it, with mode `gemini-app` and the time between the two.
- An upload with no copy before it is mode `upload`.
- His takes inside Gemini are unknown, and the record says so instead of guessing.

### G. Product events
These are designed for Claude to read and query later, so every event is plain and self-describing. Everything stays
local; there's no third-party analytics.
- **Naming:** names are object_action (`step_viewed`, `button_clicked`, `shot_selected`, `toast_shown`), each with the
  same context: session, film, step, shot, kind, build.
- **What's captured:**
  - step views with time on step (pauses when the tab is hidden)
  - shot changes
  - every button click, by its visible label (labels are already stable, since a test checks them)
  - keyboard shortcuts on Edit
  - errors and toasts shown to him
  - generation started and finished, as seen by the page
  - pictures opened large
  - Copy prompt
- **Signals derived later, not stored:**
  - back-tracks (Animate → Frames for the same shot)
  - repeated clicks on one button within a second (rage clicks)
  - clicks that change nothing (dead clicks)
  - time to the first action on a step
  - common paths
- **Not captured:** typed text (prompt edits are captured on purpose in section E), mouse paths, screen recording.
- **How it's sent:** one tracker module listens at `navigate.ts` and `api.ts` and uses one delegated click listener on
  `document`. Batches go to `POST /api/events` every 5 s, and on page hide with `sendBeacon`. A slow or lost batch
  never delays the page.

### H. Using the data
- **Analytics → Making** (next to Posts), for one film or all films, over a time range:
  - approval rate by model, tier and kind
  - takes per approved shot
  - cost per approved second (and per second that survived the user's cut)
  - rewrite rate (by the user vs by plan)
  - top reject reasons, by kind
  - Gemini-app vs in-app share
  - time per step

  Plain tables plus one bar chart each; no scores and no judgments.
- **MCP tool `query_data`:** read-only SQL (`SELECT` only, on a read-only connection), so Claude can answer "approval
  rate by model last month" in one query.
- **Dataset export:** `npm run dataset -- --film X | --style Y` writes approved frames and their captions to
  `exports/dataset-<name>/`:
  - each image with its prompt as a `.txt` caption beside it
  - a `manifest.jsonl` (source, model, style, plan version, sha256, approvals)
  - a `trainable` column taken from the model list. Each provider in `server/config.ts` gains a
    `trainOnOutputs: "no" | "check" | "yes"` with a note, so the terms live with the model, not in the engine.

### I. Bringing in existing films (no loss)
1. Copy every `project.json`, `edit.json`, `ledger.jsonl` and `plan.json` into `projects/_backups/2026-11-<dd>-to-db/`
   (playbook §9). Write a manifest of every file under `projects/` with its sha256 and size: assets, logs, exports and
   state files.
2. **Before any film moves, the backup and the media go to R2.** Upload the backup folder, the manifest and every
   file the manifest lists. Files are stored by content (`blobs/sha256/<hash>`), and each upload carries its sha256,
   which R2 checks on receipt. Then list R2 and confirm that every hash in the manifest is present at the right size.
   If any hash is missing, nothing moves (the user, Nov 16).
3. Import the films into the database. Check: `normalize(json)` deep-equals the film read back from the database, for
   every film. Any difference stops the cutover.
4. **Backfill history**, with each row marked `backfilled`:
   - generations from the `logs/` files (prompt, model, purpose, time; fal logs include seconds)
   - joined to versions by time
   - spend from the ledger
   - approvals from current statuses
   - plan versions from `git log` of `plan.json` where they exist

   Report the counts, and what could not be matched.
5. Move the old `project.json` files into the backup folder, so nothing can read stale state.

   Rollback: `git checkout pre-feature-1` plus `films:export`.

## Slices (each on its own branch, `npm run check` green, tests first, e2e clicked through, tagged before merge)
1. **R2 first, then store + film state in SQLite.** In this order:
   1. R2 client (S3 API over `fetch`, signed with Node's own `crypto`, no new dependency). Spike: one real upload,
      list and download with a checksum, and report the result.
   2. Section I, steps 1–2: the backup, the manifest, the upload, and every hash confirmed in R2. **This is the gate.**
   3. `server/store/` and the `projects.ts` read/write layer.
   4. `editor.ts` on the edits table.
   5. Updates to the MCP, sandbox, seeds and tools; `films:export`.
   6. Section I, step 3: import and check. Then the cutover.
   7. Call logs stop saving whole images. Gemini replies use `inlineData`, which `summarizeParts` (`server/lib/log.ts`)
      doesn't shrink, so every generated picture is also stored in full inside its log: about 1.4 GB of copies today.

   Tag `pre-feature-1` first. Check for clips or posts still "working" before the restart (playbook §9).
2. **Generation records + outcomes + Reject button + plan versions + prompt edits** (sections C, D, E). This includes
   the funnel test, and a test that every Generate, Approve, Reject and Use this take in test mode leaves a complete
   record.
3. **Hourly backup running** (section A): new files by hash, database snapshots, 30 days kept in R2, and a restore drill.
4. **Gemini-app link + backfill** (section F; section I, steps 4–5).
5. **Product events** (section G).
6. **Making stats + `query_data`** (section H).
7. **Dataset export with trainable flags** (section H).

## Terms report: can generated outputs train a model? (I'm not a lawyer; this needs a proper read before training anything)

| Source | What the terms say | Verdict for a style model |
|---|---|---|
| Gemini **app** (consumer; how most of the user's pictures are made) | Google Terms of Service (eff. Jul 30, 2026), "Don't abuse our services": no "using AI-generated content from our services to develop machine learning models or related AI technology" | **No** |
| Gemini **API**, paid tier (Generate in Darkroom) | Gemini API Additional Terms (eff. Mar 23, 2026): no general ban on training with outputs, but "You may not use the Services to develop models that compete with the Services". Google claims no ownership, and on paid tiers doesn't use prompts or responses to improve its products | **Check**: a private image style model may count as a competing model |
| Kling (direct terms) | User policy (Apr 21, 2026) §3.1(w): no using content made available through the services to create, train or improve models. §4.4: you own the output | **No** |
| Kling and Seedance **via fal** | fal ToS (Sep 8, 2026): no using outputs of third-party models to develop or train competing products; each model's own license applies on top | Kling: **No**. Seedance: **Check** the BytePlus terms (not verified) |

What this means: the export can and should still be built and tagged by source. A style model, though, needs frames
from a model whose license allows training on its outputs, or art the user made themselves. That decision belongs to a later
feature; this one just makes sure every frame carries its source.

## Disk space (measured Nov 16)

**The Mac has 9.5 GB free of 228 GB (95% full).** `projects/` is 5.2 GB:

| What | Size |
|---|---|
| assets | 3.0 GB |
| logs | 1.4 GB |
| CapCut exports | 0.7 GB |
| film state | 3 MB |

Files added in the last 7 days come to about 1.9 GB, during active work on one film. At that pace the Mac is full in
about 5 weeks, with or without this feature. Time Machine's drive wasn't connected, so R2 will be the only copy off
this Mac.

What this feature adds on the Mac:

| What | Local growth | Note |
|---|---|---|
| Slice 1 backup folder + manifest | about 4 MB, once | State files only; media goes straight to R2, not copied locally |
| Database (films, records, events) | about 3 MB at start, then about 15 MB a week (estimate) | |
| Database snapshots | under 100 MB | Only the last 3 kept locally; R2 keeps 30 days |
| Dataset exports | near zero | APFS clones (`COPYFILE_FICLONE`) share the original's disk blocks |
| Call logs, after the fix | **saves about 5 MB per generated picture** | |

The feature adds well under 100 MB a month locally. Fixing the logs saves more than that: about 1.4 GB already sits
in images copied into old logs. Removing those from the old logs is offered once they're confirmed in R2. It needs
the user's yes; it's never done automatically.

**R2:** 5.2 GB at the first upload, then about 1.5 GB a week. The 10 GB free tier runs out in about 3 weeks, then
it's $0.015 per GB a month (about $0.30 a month at 20 GB). Free disk space is the real constraint: once films are safe
in R2, moving older films' media off the Mac is worth a decision.

## Risks
- **`node:sqlite` is still marked experimental** in Node 22 (no flag needed). Kept behind `server/store/`; the fallback
  is `better-sqlite3` behind the same interface.
- **Moving film state is the riskiest step.** Mitigations:
  - the whole-document shape is kept
  - every film is deep-equal checked before cutover
  - backups are taken first
  - `films:export` restores any film
  - stale-`rev` writes are refused
- **Two processes write:** the server writes and the MCP reads. WAL mode plus `busy_timeout` handle that; the MCP never
  writes films.
- **Restarting mid-job:** slice 1 restarts the server. Pending clips are kept (`clip.pending` is in the document);
  pictures being generated at that moment fail, so check first.
- **Event volume:** an estimated few thousand events a day, which is small. Events are kept forever, with no pruning
  until the store is moved.

## Verification
- `npm run check` green on every slice.
- New unit tests:
  - store read/write round-trip, and a stale-`rev` write is refused
  - import deep-equal check on copies of the real films
  - funnel test: no `addSpend` outside `recordGeneration`
  - every route that generates leaves a complete record
  - prompt-edit merging
  - plan-version diffing
  - Copy prompt → upload linking
  - `query_data` refuses anything but `SELECT`
- e2e (`npm run e2e`):
  - Reject + reason chip on a frame and a clip, with the record checked through `/api/data`
  - Making tab renders with seeded data at 320 and 1440 px
  - step and button events arrive
- Real-world checks:
  - one real R2 upload and download
  - after slice 2, one real generation on a film, then show the user its full record
  - after slice 4, the backfill report on every film
- Done-when queries (written into the feature doc):
  - "approval rate by model last month" is one `SELECT … GROUP BY model` over `generations ⨝ outcomes`
  - "top reject reasons for frames" is one `SELECT reason, count(*) … WHERE kind IN ('kf','end','still')`
  - the dataset export runs on one film
  - every film is checked against its backup with nothing lost

## Docs to update when building
- Playbook §9: storage, backup and restore, the films:export command, button list + `✕ Reject`. Today it wrongly says
  GitHub holds film state; `project.json` is git-ignored.
- `CLAUDE.md` storage line.
- One History line per slice.

## Slice 1b: cloud-first storage (Nov 17–18)

The user's call (Nov 17): Darkroom stores data like a regular app, not on the Mac. Done before slice 2, so the records it
collects start in their final home.

- **Database: Neon Postgres** (project `super-poetry-55307839`; branches `production` and `dev`). Chosen over Supabase
  (free plan pauses after 7 idle days; Pro is $25/month) and Cloudflare D1 (not Postgres; built for Cloudflare's own
  servers) as the cheapest that never pauses: free now, roughly $1–3/month on pay-as-you-go if outgrown. Plain Postgres
  through `pg`, so moving host later is a connection string and a checked copy. Measured Nov 17: first connection 334 ms,
  a save about 60 ms, a query 26 ms, 1.0 s after 6 idle minutes.
- **Roles:** Darkroom signs in as `darkroom_app` (read, add, update; never delete, empty, drop or change tables);
  `darkroom_read` reads; the owner only migrates and moves films, from `~/.config/darkroom/owner.env`.
- **Only real Darkroom touches production;** tests, `npm run mock` and worktrees use `dev`, one schema per run.
- **Media in R2 first** (`assets` table), the Mac a cache; trimming the cache only reports until the user switches it on.
- **Call logs** complete in R2, indexed in Postgres, never in a save's way; all 2,487 old log files imported (`npm run logs:import`, Nov 19), each checked against its file; the files are untouched.
- **Backups:** nightly snapshot of every table, a restore drill, offsite file copies; the way back is
  `films:export` → `pre-cloud` → `films:import` (rehearsed exactly).
- **Moved Nov 18:** 8 films, 3 timelines, 612 spend lines into `production`, each read back exactly; the SQLite file
  is kept as it was.
- **After the move, Nov 19:** 867 asset files recorded (all in R2, 3.18 GB, matching the files on disk); the restore drill
  restored 8 films, 3 timelines, 612 spend lines, 2,487 calls and 868 asset rows exactly.

## Slice 2 built (Nov 19)

Tables `generations`, `outcomes`, `plan_versions`, `prompt_edits` (migration 5; production needs `npm run db:migrate` before Darkroom restarts). `recordGeneration` in `server/services/projects.ts` replaces `addSpend` for frames, sheets and clips and saves with the film in one transaction; outcomes (approved, unapproved, rejected, replaced, small-fixed, restored, take-chosen, cleared) are written by the picture and clip actions. `✕ Reject` and the reason chips (`shared/reject.ts`) are on picture and clip cards, not on character or prop sheets yet. Every Load stores the plan and each changed prompt as a `plan` edit; page saves store `aidan` edits, merged within 2 minutes. Not yet: a failed generation row, provider request ids, plan versions written by the MCP publish (Load only), the kept/cut-in-the-final-edit outcome.

## Slice 4 built (Nov 19)

Migration 6 (production needs `npm run db:migrate` before Darkroom restarts): table `outside_copies`, and `backfilled` and `source_key` columns on `generations` and `outcomes`, `backfilled` on `plan_versions`.
- **Gemini-app link (section F).** After Copy prompt or Copy for Gemini puts the text on the clipboard, the page posts `/frames/:kind/:item/copied` and the server keeps an open record (exact prompt, fix text, the pictures to attach with their hashes). The next upload on that card within 24 h (frame, last frame, setting still, character sheet, prop sheet) closes every open copy of the card and is stored as a generation with mode `gemini-app` (prompt, attach list, seconds between copy and upload); with no copy it is mode `upload`. A crop made in the app is neither. Both rows say `params.takesKnown: false`: his takes inside Gemini are unknown. Copies older than 24 h stay open, so "copied, never uploaded" can be counted.
- **Backfill (section I, step 4).** `npm run history:backfill [-- film ...]` (after `npm run logs:import`): generations from the call logs (image and clip calls only), joined to the picture by the hash of the reply, else by the time of the version or take, and to the spend line by its note and time; approvals from what is approved now; plan versions from `git log` of `plan.json`. Rows are marked `backfilled`, keyed by source, and a second run adds nothing. A call Darkroom already recorded live (same item, within 60 s) is skipped. Unmatched calls and spend lines are counted in the report. Backfilled approvals carry no decision time.
- **Step 5 (move old `project.json` files into the backup folder)** was done at the slice 1 cutover (`projects/_backups/2026-11-17-cutover`); nothing to do here.
- Still not done (later slices): Reject on character and prop sheets, plan versions from the MCP publish, failed-generation rows and provider request ids for live calls, the kept/cut outcome.

## Slice 5 built (Nov 19)

Migration 7 (production needs `npm run db:migrate` before Darkroom restarts): table `events`, added to the backup and restore drill. The page (`web/js/events.ts`) sends batches to `POST /api/events` every 5 s and on page hide with `sendBeacon`; the route stores a batch whole or refuses it whole and never lets a failed write reach the page. Names are in `shared/events.ts`: `step_viewed`, `step_left` (seconds with the tab showing), `shot_selected`, `button_clicked` (visible label), `shortcut_pressed` (Edit; a fixed key list, so typing is never read), `toast_shown`, `generation_started`/`generation_finished` (pictures by the request; clips when the jobs poll sees them end), `prompt_copied`, `page_hidden`. Every event carries session, film, step, shot, kind, build; test mode is flagged `mock`. Typed text, mouse paths and recordings are not captured.
- Not done: "pictures opened large" (the page has no large view to hook), derived signals (back-tracks, rage and dead clicks, paths) are left for slice 6 queries.

## Slice 6 built (Nov 19)

Migration 8 (production needs `npm run db:migrate` before Darkroom restarts): `mock` on `prompt_edits`, so test-mode edits stay out of the stats like every other row. Nothing else is stored.
- **Analytics → Making** (next to Posts; `web/js/tabs/making.tsx`, `GET /api/making?film=&days=`, `server/store/making.ts`): approval rate by model, tier and kind (what Darkroom made; uploads and Gemini-app pictures excluded; an approval they later undid doesn't count), takes per approved shot, cost per approved clip second (all clip spend over approved seconds), rewrite rate by the user and by plan (items rewritten after a result over items with a result), top reject reasons by kind, in-app vs Gemini-app vs upload share, time per step. Plain tables, a bar where a share helps. Test-mode rows only show in test mode.
- **Derived signals** (`shared/signals.ts`, read from events when asked, never stored): rage clicks (3 or more clicks on one button within 1 s), dead clicks (a click with no later page event and no outcome or prompt-edit record for its film within 2 s; some buttons only change the film, so the page calls it "no recorded effect"), back-tracks (a step viewed after a later step for the same shot), time to first action per step, common step-to-step paths.
- **MCP `query_data`**: one SELECT or WITH...SELECT, no semicolons, run in a read-only transaction that is always rolled back, 10 s limit, 500 rows, table names resolve in the run's schema.
- Not done: cost per second that survived his cut (the kept/cut outcome isn't recorded yet).

## Slice 7 built (Nov 19)

No migration; nothing to run on production. `npm run dataset -- --film X | --style Y [--name N] [--test-mode]` (`server/services/dataset.ts`) writes every approved picture (not clips; an approval he later undid doesn't count; test-mode rows only with `--test-mode`) to `exports/dataset-<name>/`: the image (APFS clone), its prompt as a `.txt` caption, and `manifest.jsonl` (film, file, kind, source mode, provider, model, style, plan version, sha256, approvals, `trainable`, `terms_note`). It refuses a folder that already has files and only reads the database. The terms live with the model: each video model in `server/config.ts` has `trainOnOutputs` and `trainNote`, and `OUTPUT_TERMS` covers `gemini`, `gemini-app` and `upload`; `server/lib/terms.ts` picks one, and an unknown source is `check`. Kling is `no`, Seedance and the Gemini API `check`, Gemini-app `no`; uploads are `check` too (Darkroom can't tell the user's own art from a Gemini-app download). Pictures missing from the Mac are fetched back from R2.
- Still not done: the kept/cut outcome (so no cost per surviving second), failed-generation rows and provider request ids, Reject on character and prop sheets, plan versions from the MCP publish.

## Slice 8 approach and build (Nov 25): the six items left over from slices 2, 4, 6 and 7

Plan, written before building, for each item below; what actually shipped is folded in since this was built in one pass
rather than checked back in after each slice. **No migration**: everything these six items needed was already in
migration 3's shape from slice 2 — `generations.error`, `generations.output_file` and `generations.request_id` are
already nullable, and `outcomes.kind` is free text with no database-level CHECK constraint, so adding `kept`/`cut`
as new values is a TypeScript-level change only (`OUTCOME_KINDS` in `server/store/records.ts`), not a schema one.
Nothing here needed migration index 9; if a real schema change turns out to be needed later, that index is still free.

1. **Kept or cut, per clip.** Plan: hook into the one place Darkroom already reads the Edit timeline to make a real
   file — `editor.ts`'s `render()` — rather than `exporter.ts`'s CapCut-folder export (which copies every shot by
   plan order, not by what's actually in the cut, and isn't "the final cut" since Nov 7). Built: `recordClipOutcomes`
   (`server/services/editor.ts`) runs right after ffmpeg finishes and before the result becomes the film's final
   video: for every `clip` generation, it's `kept` (with the seconds actually used, summed across every place that
   file appears on a visible, non-audio track) if its output file is anywhere in the just-rendered timeline, `cut`
   otherwise. A render is an event, like every other outcome, so re-rendering after a further edit adds a new
   row rather than rewriting history; Making (item 5) always reads the latest one per generation.
2. **Failed generations.** Plan: extend `recordGeneration`'s existing funnel (`server/services/projects.ts`) rather
   than add a second path, since the funnel test (`addSpend` only called from `recordGeneration`) is the thing
   guaranteeing nothing can spend money off the books. Built: `recordFailedGeneration`, called from the same three
   catch blocks `recordGeneration` already has a success branch in (`images.ts` frames, `images.ts` sheets,
   `video.ts` clips) — same row shape, `cost: 0`, `output_file`/`output_sha256` null, `error` set. `ProviderError`
   (`server/lib/retry.ts`) gained a `requestId`, filled in by fal.ts wherever a submission's `request_id` is already
   known when the failure happens. Gemini's REST API doesn't hand back a call id in this implementation, so those
   rows carry `request_id: null` — a gap in what Gemini gives Darkroom, not in the recording. A clip still running on
   fal (`stillRunning`) is not treated as failed yet: it stays pending, and only a real, final failure (including one
   hit later, resuming after a restart) leaves a row. ElevenLabs calls (voiceover/sound-effect drafts, feature 8)
   were left alone — see the open question below.
3. **Reject on character and prop sheets.** Checked before building anything: `sheetAction` (`server/services/images.ts`)
   already handles `kind: "sheet" | "prop"` through one function, and the Characters-page UI model
   (`web/js/components/studio/models/sheet.ts`) already wires `reject`/`onReason`/`onUnreject` for both, per the
   "Nov 20" comment already in that code. This is the same `applyRejectReason`/`undoReject` pattern locations use.
   Nothing was added, since it already works identically for both.
4. **A plan version on every MCP publish.** Plan: write it from `mcp/draft.ts`'s `publish()`, the only place
   `plan.json` is written by Claude, using the versioning helper slice 2 already built for Load
   (`insertPlanVersion`) with a new `source: "publish"`. Built exactly that: every successful publish — whether or
   not the user ever clicks Load — is now its own `plan_versions` row, so "what did Claude actually send" can be read
   even for a plan they never loaded.
5. **Cost per second that survived the cut.** Plan: this is a ratio over the whole exported film, not a sum of
   clips' individual trimmed seconds (a transition can make a shot's used seconds differ from the export's run
   time), so it reads the film's own `final.seconds` (already set by `setFinal`/`adoptFinal`, `server/services/final.ts`)
   rather than summing item 1's per-clip seconds. Built: `costPerSurvivingSecond` in `server/store/making.ts`
   (latest `kept` outcome per clip generation's cost, summed, over every film in scope's `final.seconds`), shown in
   Making next to the existing cost-per-approved-second line (`web/js/tabs/making.tsx`).
6. **Automatic trim of old, already-imported files.** Plan: scope to what the codebase can actually answer "was this
   imported?" about with certainty — the pre-Nov-18 call-log JSON files `npm run logs:import` (`server/services/old-logs.ts`)
   already brings in and verifies byte for byte against the database. Built: `server/services/logs-trim.ts`
   (`trimOldLogs`), read-only by default like `cache.ts`'s media-cache trim (`DARKROOM_LOGS_TRIM=on` to actually
   remove, reported either way at `storage.logsTrim`): a file is removed only if it's independently re-verified,
   right now, against the database (same check `logs:import` uses, factored out as `logFileVerified`, never trusting
   a past import) AND is 30+ days old by its own mtime. Everything else — not yet imported, imported but no longer
   matching what's on R2, or too young — is left alone. Checked daily, same cadence family as the cache trim.
   **"Old test output" is not covered**: nothing in the codebase tracks Playwright's `test-results/`/`playwright-report/`
   output (or anything else that might be meant by "test output") as "imported into the database," so there is no
   way to apply the same "verified AND old" rule to it without guessing at a rule that was never specified. Per
   "default to leaving things alone when state is ambiguous," it was left out rather than wired to an invented rule.
   Flagged for the user below.

### Open questions for the user (not guessed at)
- **"Old test output"**: what did this mean? If it's Playwright's `test-results/`/`playwright-report/`, those were
  never "imported into the database" in any sense the code has today, so the item's AND-condition can't apply to
  them as written. If it's something else (an old `projects/_to_delete/`-style folder, or logs that test runs left in
  the real `logs/` folder before the sandbox existed), say which, and whether "imported" should mean something
  different for it than it does for call logs.
- **ElevenLabs generation rows**: today ElevenLabs calls (voiceover/sound-effect drafts) never go through
  `recordGeneration` at all — even a successful one isn't a `generations` row; spend is tracked by a separate
  throttle/balance system entirely (outside feature 1). Item 2 asks for a failed ElevenLabs call to leave a row
  "like fal/etc." Wiring that in would be the *first* write of any kind from that path into this table, not an
  extension of an existing one — a bigger change than "add the failure case," and arguably a new feature 1 slice of
  its own (recording ElevenLabs generations, success and failure, consistently). Left undone rather than
  half-building a new recording path under this task's scope; flagging instead of guessing whether that's wanted,
  and if so, for voiceover drafts only or sound effects too. **Done in slice 9 below.**
- **Gemini's request id**: Gemini's current REST shape gives Darkroom nothing to key a request on, so every
  Gemini-sourced `generations` row (success or failure) has `request_id: null`. That's a gap in what the provider
  hands back today, not a bug here; worth knowing if Gemini's API ever starts returning one (a `responseId` field,
  or a response header) so it can be picked up. **This was wrong — see slice 9: Gemini already returns one, and
  slice 8's rows were never reading it.**

## Slice 9: Gemini and ElevenLabs generation rows, with each provider's real request id (Nov 25)

Both open questions above turned out to need a real check against each provider's live API, not just the finding
already on record — the first check was wrong on both counts.

- **Gemini's request id.** Checked for real against the live `generateContent` endpoint (body and response headers,
  both): every successful reply, including a blocked one with no image and no error, carries a top-level
  `responseId`. There was never nothing to key on; slice 8 just never read the field. `gemini.image()` now returns
  it, and `images.ts` (Generate, Small fix, sheets) and `views.ts` (views) thread it into
  `recordGeneration`/`recordFailedGeneration`. An HTTP-level error response (a non-2xx status) genuinely has no id
  in either the body or the headers — confirmed, not assumed — so those rows still carry `request_id: null`.
  **Views also never got a failed-generation row at all** (slice 8 item 2's "same three catch blocks" — frames,
  sheets, clips — didn't include `views.ts`'s `generateView()`); that catch block now calls
  `recordFailedGeneration` too.
- **ElevenLabs generation rows.** `editor.ts`'s `makeAudioDraft()` (the only call site in scope; `makeVoice()`'s
  manual voiceover line was left alone) now wires both `eleven.speak()` and `eleven.soundEffect()` into
  `recordGeneration`/`recordFailedGeneration`, success and failure, `cost: 0` (ElevenLabs spend stays on its own
  usage-guard system, never the dollar ledger — a $0 spend line through the one funnel is a no-op there, not a
  second path). Checked for real against both live endpoints: `/v1/text-to-speech` hands back a `request-id`
  response header (kept, over the `history-item-id` header it also returns, to match the column's own name); error
  responses from the same endpoint have no `request-id` header, but the error *body* itself carries a `request_id`
  Darkroom wasn't reading, now captured too. `/v1/sound-generation` hands back no identifying header or body field
  at all, on success or failure — confirmed absent, so `request_id` stays `null` there, same discipline as an
  HTTP-level Gemini error.
- No migration: `generations.request_id` was already nullable text, and `"voiceover"`/`"sfx"` extend the free-text
  `kind` column the same way slice 8 added `kept`/`cut`.
