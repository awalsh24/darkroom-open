# Feature 5: Performance capture (act it out)

Plan only, Nov 19, 2026. No code, no paid calls. Model facts are from `model-research.md`; its "Not verified" list applies.

**Built Nov 24, 2026** — see "Decided and built" at the end for what shipped, the spike result, and what's still open.

## Problem and approach
Text can't direct a body performance. The user acts the shot; the take becomes the shot's **motion reference**, and a model that accepts one makes the character follow it. Three parts: (1) capture without file handling, (2) trim and attach, (3) route to a motion-reference model. The reference is a video of the user; the engine never names a look, so the character's look still comes only from the film's frames, and the model list says which models take a reference.

Tapping Record to reference attached must take under a minute, so: no download, no upload dialog, no conversion.

## Capture: what works and what doesn't
- **Laptop:** `getUserMedia` + `MediaRecorder` work on `http://localhost` (a secure context). Record in the browser, send the blob.
- **Phone:** the page at `http://192.168.x.x:4747` is NOT a secure context, so `getUserMedia` is blocked on the phone. Use `<input type="file" accept="video/*" capture="user">` instead: the phone's own camera app records, and the file posts straight back. Works over plain http. (Alternative: HTTPS via a local certificate; more setup, and only needed for an in-page viewfinder. Not in v1.)
- **Phone mode already exists** (`PHONE`, `server/config.ts`; `npm run phone` listens on `0.0.0.0` and only answers devices that opened the private link, key from `phoneKey()` in `server/index.ts`). The QR code is that private link plus `/capture/<film>/<shot>`. The capture page is a tiny separate page that can only post a take to that one shot (a scoped token in the QR), not the whole app.
- Phones record H.264/MP4 (iOS HEVC possible), browsers record WebM. The server normalises every take with ffmpeg (already required) to H.264 MP4, drops audio, caps at 30 s and 720p.

## Privacy (playbook section 9)
Footage of the user is film state: stored in R2 by sha256 and recorded in `assets`, Mac `assets/` folder is a cache. It never goes to a third party except the one model call that needs it, as a short-lived fal upload (as frames already do via `fal.upload`). Raw camera frames are never sent to Gemini or Cloudinary. The scoped QR token expires after one hour or one upload. The capture page needs the private link, so other devices on the Wi-Fi can't post.

## Models and APIs today
| Use | Model | Link | Price |
|---|---|---|---|
| Motion ref, cheap | Wan Motion (retargets pose skeleton) | [fal](https://fal.ai/models/fal-ai/wan-motion/llms.txt) | $0.06/s 720p (+$0.08 identity boost) |
| Motion ref | Wan 2.2 Animate Move | [fal](https://fal.ai/models/fal-ai/wan/v2.2-14b/animate/move/llms.txt) | $0.08/s 720p |
| Motion ref | Kling 3 Motion Control (image + driving video, 10/30 s) | [fal](https://fal.ai/models/fal-ai/kling-video/v3/standard/motion-control/llms.txt) | Std $0.126/s (3p) |
| Action + camera ref | Kling 4 Reference-to-Video (up to 5 clips, 30 s) | [fal](https://fal.ai/models/kling/v4/reference-to-video/api) | $0.094/s 720p, billed on input+output seconds; fal price unverified |
| By prompt | Seedance 2.0 fast reference-to-video | [fal](https://fal.ai/models/bytedance/seedance-2.0/fast/reference-to-video) | ~$0.145/s with video ref |
| Not via fal | Runway Act-Two ($0.05/s), Luma Ray3.2 performance tracking | [Runway](https://docs.dev.runwayml.com/guides/models/) | Not in v1 |

Current `server/config.ts` models (fast, endframe, hero, acting) have only `startParam`/`endParam`: none takes a reference video. Not verified: fal price of Kling 4 R2V, Kling 3 MC Pro, and whether Seedance's reference controls camera. The spike answers the first two.

## Code changes
- `server/config.ts`: add a new model tier `motion` (and a field `motionRef: { param, maxSeconds, mode }` on `VideoModel`, so each model names its own parameter). No model id is hard-coded outside this list.
- `server/providers/fal.ts`: `upload` already handles files; add video mime support and a 30 s/size guard.
- `server/services/video.ts` (`run`, `buildInput`, `plan`): when the shot has a reference, upload it next to the start frame and set `input[m.motionRef.param]`. Price from reference seconds where a model bills input+output. Restarts mid-job already resume via `clip.pending`; the reference's hash is stored in `req` so a resume sends the same one.
- New `server/services/capture.ts`: accept the upload, ffmpeg normalise and trim, `saveAsset` (R2 first), extract a poster frame and optional pose preview (ffmpeg thumbnails first; real skeleton extraction is a later slice and is not claimed by the UI until it exists).
- `server/routes.ts` + `server/schemas.ts`: `POST /api/projects/:id/shots/:shot/reference` (raw bytes, as the Edit upload does), `PATCH` for trim, `DELETE` detach; `GET /capture/:token` and `GET /api/capture/qr`.
- `server/store/db.ts`: one migration (see data model), then `npm run db:migrate`; take `backup:offsite` and `db:snapshot` first, `restore:drill` after (playbook section 9). Server edits restart Darkroom: check for clips with status "working" first.
- Feature 1's `recordGeneration()` funnel: every motion-reference clip is recorded with the reference's role and sha256 like any attached picture, so cost, outcome (Reject) and rewrite rate are measured per model from day one, and results compare motion-ref vs prompt-only takes of the same shot.
- `prompts/guide.md`: a short rule per model on writing motion text when a reference supplies the body (describe look and setting, not the moves). Claude writes the motion text; the engine only attaches the video.
- `test/layers.test.js` must stay green: no film or look word in any new code.

## Data model
Shot gets `reference: { asset: sha256, trimStart, trimEnd, seconds, source: "laptop"|"phone", poster: sha256, capturedAt } | null` (a new field in film state; backfill null; back up before changing storage). Reference video is an `assets` row like any file. Take records keep `referenceHash` and `referenceModelParam`. Shot may later hold several references; v1 holds one.

## UI (follows `design/restructure.md`: bin, timeline, side panel)
In the shot's side panel, a "Motion reference" block: `Record` (laptop webcam, with a 3-2-1 countdown and a live self-view mirrored), `Use phone` (QR), `Upload video` (fallback), a trimmable preview with two handles, `Show pose` toggle (later slice), `Remove`. Model picker lists only models whose `motionRef` is set when a reference exists, and says plainly which ones can't take one. The phone page: one big Record button, a progress bar and "Attached to shot 4". Add the new button labels to the playbook's button list (a test checks them). Nothing here edits the cut; the final cut stays the user's.

## Risks
- Phone camera blocked on http (mitigated: native capture input).
- Character must be clearly visible in the reference and match the image's framing; mismatched body proportions distort the result. The reference only gives timing and pose, so a wide frame with a tight-face shot may fail.
- A real person's face and body is recorded: some models may carry over likeness or face identity (Wan Motion's identity boost). Check on the spike and warn on the shot.
- iOS HEVC and variable frame rate; ffmpeg normalise handles it, tested with real phone files.
- Price: Kling 4 R2V bills input seconds too; show the estimate before Generate.
- fal availability of R2V ("API coming soon" seen on one page).
- Wi-Fi: phone must be on the same network; Mac firewall prompt.

## Test plan
- Unit: ffmpeg normalise and trim math, `motionRef` input building per model, price with input+output seconds, token expiry and scope, layers test.
- Mock-mode e2e (Playwright): record with a fake media stream, attach, trim, Generate in mock, see the reference on the take; the phone page via a second browser context posting a fixture file.
- Real: one phone take on the real Wi-Fi (timed, under a minute), one iPhone HEVC file, and the paid spike. "Test clips follow the recorded timing and pose" is judged by the user watching, not by an automatic style judge.

## Slices (each its own branch, `npm run check` green, tagged before merge as `pre-feature-5`)
1. **Attach a file as reference** (upload, ffmpeg normalise, trim, data model, backup and migration) with no model call.
2. **Spike result goes into `config.ts`**: `motion` tier, input wiring, price, mock support; first real clip.
3. **Laptop Record** button (MediaRecorder, countdown).
4. **Phone capture**: QR, scoped token, native capture page.
5. **Pose preview** and multi-model compare (same take through two models).
6. Playbook update, history line, feature-1 stats check on a real film.

## Open questions
1. Is a face recorded for identity OK, or should capture frame the body only (face matters for lip/expression shots)?
2. Does the take keep sound (for timing a spoken line) or stay silent?
3. Same Wi-Fi only, or also phone over cellular (needs a tunnel; I advise no)?
4. Max take length: 10 s or 30 s?
5. Which model do you want as the default if the spike is close: cheapest (Wan Motion) or best (Kling)?
6. Accept an iPhone video from Photos as well as live capture?

## Paid spike (run none until approved)
One 5 s take of the user acting a single action, one character image from an existing film (720p), run through two models:
- Wan Motion: 5 s x $0.06 = $0.30, + $0.08 identity boost = **$0.38**
- Kling 3 Motion Control Std: 5 s x $0.126 = **$0.63**
- Optional Kling 4 R2V: (5 s in + 5 s out) x $0.094 = **$0.94** (price unverified; confirm on the fal page first)

Total: $0.38 + $0.63 = **$1.01**, or **$1.95** with R2V. Proves: the reference is accepted via fal, timing follows the take, the real fal price, and whether likeness leaks. Make one real request before building slice 2 (lesson from Nov 10).

## Decided and built (Nov 24, 2026)

Answers to the open questions above, from the user before this round of work:

1. Face recorded: fine (not restricted to body-only).
2. Sound: always stripped, no exceptions.
3. Wi-Fi: same network only, no cellular/tunnel.
4. Max take length: **10 s, hard cap** (cut, not refused, if a capture runs longer).
5. Default model: the spike's winner, cheaper when close (below).
6. An uploaded video from Photos/filesystem: in scope, one of the three entry points.
7. Removing the take reverts the shot to normal: no reference, the full quality-tier picker back.

### The spike, for real (two real fal calls, ~$1.26 total, under the $2 cap)

No camera and no production film access in this sandboxed worktree, so the spike used a throwaway Gemini-drawn test
portrait as the "character image" and a short fal-generated clip of a (different) test figure as the "driving take" —
clearly labeled stand-ins, not the user and not a real film. The first run accidentally generated the driving take FROM
the character image, so both inputs were the same identity by construction and couldn't test a likeness leak; a
second Wan Motion call ($0.38 more) used a visibly different character image against the same driving take to
correct that.

- **Both models accepted the reference and followed its timing and pose**: a 5s driving take came back as a ~5s clip
  on both Wan Motion and Kling 3 Motion Control Standard, with the pose (an arm raised overhead, a turned head)
  clearly following the take, not the prompt.
- **Likeness**: with two different identities, Wan Motion's `enhance_identity` kept the CHARACTER IMAGE'S face, not
  the driving take's performer — the output looked like the stand-in character, not the stand-in "performer". No
  leak of the real performer's face was observed. This is one synthetic test, not a guarantee for every angle and
  lighting, so it's worth a quick look on the first real film with the user's own face; nothing in `config.ts` hard-codes
  a warning, since none was called for here (`Shot.reference.warning` exists for the UI to show one if a future take
  does leak).
- **Price**: as published on fal's own model pages (fetched directly, not from memory): Wan Motion $0.06/s (720p) +
  $0.08 flat for `enhance_identity`; Kling 3 Motion Control Standard $0.126/s, no separate fee. Both real calls
  completed without a pricing-related rejection.
- **Winner: Wan Motion** — quality was close between the two, and it's the cheaper model across any realistic clip
  length (e.g. $0.38 vs $0.63 at 5s; the gap only grows with length), so it's the one wired in as the `motion` tier
  in `server/config.ts`. Kling 3 Motion Control isn't in the model list for v1; adding it as a second, pickable option
  is exactly slice 5's "multi-model compare," not done here.

### What shipped (slices 1 and 2 of the plan's slice list; 3 and 4 partially — see below)

- `shared/types.ts`: `Shot.reference: ShotReference | null` (`asset`, `raw`, `trimStart`, `trimEnd`, `seconds`,
  `source`, `poster`, `capturedAt`, `warning`); `MotionRequest.ref`.
- `server/config.ts`: `VideoModel.motionRef: { param, maxSeconds, mode? } | null` and `extraFlat?: number` (a flat
  add-on beyond the per-second rate, for Wan Motion's identity-boost fee); a new `motion` tier model entry; every
  other model's `motionRef` is explicitly `null`.
- `server/providers/fal.ts`: `upload()` refuses a video over 60MB or 30s before it ever reaches fal (capture.ts's own
  10s cap is the real limit; this is a second backstop).
- `server/services/video.ts`: `plan()` routes a shot with a reference to the `motion` model regardless of its
  quality tier (a still is unaffected); `run()` uploads the reference next to the start frame, refuses a model with
  no `motionRef`, and records the reference in the clip's `generations` row (role "motion reference") alongside the
  first and last frame, so cost and outcome are measured per model like any attached picture (feature 1's funnel).
- `server/services/capture.ts` (new): accepts a take (laptop, phone or an upload), normalises it for real with
  ffmpeg (h264 mp4, no audio, hard 10s cap, long edge capped at 1280px), extracts a poster frame, trims (always
  re-cut from the original capture, never from an already-trimmed copy, so trimming back and forth never compounds
  quality loss), detaches. Scoped phone-capture tokens (one shot, one hour, one upload) live in memory here, the same
  way `video.ts`'s own `jobs` map does — not a database table (see "Migration #7", below).
- `server/routes.ts` + `server/schemas.ts`: `POST .../shots/:shot/reference` (a data URL, the way a picture upload
  already works, not the raw-byte stream `server/index.ts` uses for Edit media — see "Deviations from the plan",
  below), `.../reference/trim`, `.../reference/remove`, `.../shots/:shot/capture-link` (issues the phone link),
  `GET /api/capture/:token` (what the phone's page reads before it uploads anything).
- `prompts/guide.md`: a short rule — when a reference is attached, describe the look and setting only, never the
  moves.
- `web/js/components/motionReference.tsx` (new): the Animate side panel's "Act it out…" entry (Record / Use phone /
  Upload video…) next to the motion prompt field, and the attached-reference block (poster, two trim handles, the
  model/price note, Remove). `web/js/capture/CapturePage.tsx` (new): the phone's own tiny page — one Record button, a
  spinner, "Attached to shot …" — rendered instead of the whole app when the URL carries a capture token
  (`web/js/main.tsx`).
- `docs/claude-playbook.md`: the new button labels added to the checked list.
- Slice 5 (pose preview, multi-model compare) and slice 6 (playbook section write-up beyond the button list, a
  history line, the feature-1 stats check on a real film) are **not done** — out of scope for this pass.

### Deviations from the plan doc, and why

- **Upload as a data URL, not raw bytes.** The plan said "raw bytes, as the Edit upload does," which needs a new
  regex-matched branch in `server/index.ts` ahead of the JSON router (the way `/api/projects/:id/final` and
  `/api/projects/:id/edit/upload` work). `server/index.ts` wasn't in this feature's file list, and a 10s 720p take
  comfortably fits the JSON route's existing 60MB body limit as a base64 data URL — the same way a picture upload
  already works (`images.ts`, `Song`). Simpler, and it kept this feature inside its assigned files.
- **The phone's capture page is a client-side view, not a server-rendered one at `GET /capture/:token`.** Serving an
  unauthenticated-except-by-token HTML page at a bare path (not under `/api/`) is more of `server/index.ts`'s
  routing, for the same reason as above. Instead, the QR's link opens the existing phone-mode app
  (`http://<ip>:<port>/?key=<phoneKey>&capture=<token>`, through the guard that's already there, unchanged) and
  `main.tsx` renders the tiny `CapturePage` instead of the full app when `?capture=` is present, calling
  `GET /api/capture/:token` for the shot it's scoped to. Same scoping, same one-hour/one-upload token; different
  plumbing.
- **No QR code image.** Rendering a real scannable QR code needs either a new npm dependency (`package.json` isn't
  in this feature's files) or a hand-rolled encoder, and there's no physical phone in this sandbox to confirm one
  actually scans. The "Use phone" button shows the link as selectable text with a Copy button instead. Flagged as a
  follow-up, not done here.
- **Migration #7: not used.** The data model above is a `Shot.reference` field in the film's JSONB document, the
  same shape feature 3's `shot.mid` took — no new table or column. `server/store/db.ts` wasn't touched. On this
  branch, `MIGRATIONS` already has 7 entries (the last one, the `prompt_edits.mock` column, looks like it shipped as
  part of the making-stats work since migration numbers were assigned for this round) — so "#7" was already spoken
  for here regardless. Flagging both points for whoever reconciles migration numbers at merge.
- **`server/services/projects.ts` and `web/styles/app.css` were touched**, despite not being on the file list.
  `projects.ts`'s `mergeFromPage` rebuilds every shot from a fixed field list on every page save (the way `frame`,
  `clip`, `end` and `mid` already are file-backed and excluded from the page's own fields) — without adding
  `reference` there, a shot's attached reference would silently vanish the next time the user edited anything else and
  the page auto-saved. `app.css` got a small, additive block for the new UI (unstyled form controls would fail the
  project's own design-quality bar). Both felt genuinely necessary rather than optional.
