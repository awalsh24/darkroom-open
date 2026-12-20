# refs-not-words: overnight decisions log

Working log for the overnight run on `feature/refs-not-words` (sessions 2 and 3), started 2026-12-03. The user is
asleep; everywhere a prompt said "ask me" or "wait for my OK," the call below was made unilaterally, kept easy to
change, and is recorded here for morning review. The morning report goes at the very top of this file once
everything is done or stopped.

---

## Session 2: pictures carry the look and the scene, words carry placement and change

Status: in progress.

### Decision: where the short "what the picture can't show" block lives

New top-level plan field **`styleLimits`** (short string, same shape as `motionStyle`/`negative`: a few words to one
sentence the user edits on Film settings, e.g. "No mouths move unless the shot says so. Full-bleed, no border. Light
film grain."). Not a split of `style`: `style` stays the full descriptive bible, still needed (a) to generate the
style frame itself (it's defining the look, so it needs the whole description) and (b) as the fallback for any film
that hasn't approved a style frame yet, so nothing breaks before one exists. `styleLine()` now sends the full
`p.style` bible only when there's no approved style reference yet, or when composing the style frame's own prompt;
once `p.styleRef` is set, every other prompt gets `p.styleLimits` instead. Easy to change: it's one new field, one
branch in `styleLine()`.

### Decision: the style frame is a location, not a new "kind"

Darkroom already has a full picture pipeline for locations (prompt, Generate via Gemini, Approve/Reject, versions,
Earlier version/Use this version, Copy prompt, the "Use as style reference" menu item). Building a 7th `ComposeKind`
("style") end-to-end — schemas, routes, compose.ts dispatch, a new findTarget case, a new web model — would touch a
lot of surface area with no human review until morning. Instead: the style frame is a plain `Location` with a new
boolean `styleFrame: true`. At most one per film (plan check errors on a second). It reuses every existing location
mechanism as-is. Approving it sets `p.styleRef` automatically, but **only the first time** (only when `p.styleRef`
is currently null) — matching "once approved it becomes the reference" while still honoring "never swap
automatically" afterward (the user re-promoting a different picture later is never overwritten by a later re-approval
of the style frame). The style frame's own prompt never attaches `styleRef` to itself and always gets the full
style bible, never `styleLimits` — it's the thing defining the look, not consuming it.

### Decision: the new step's UI (describing it in place of asking; built as described)

A new step, key `"style"`, titled "Style Frame", inserted before Characters (so: Story, **Style Frame**, Characters,
Locations, Frames, Animate, Edit, Post). It reuses the exact same single-card Studio/AssetEditor shell every other
picture step already uses (the same component Characters/Locations render through) — no new editor UI, just a new
thin step module that shows the one `styleFrame: true` location (or an empty state, "Nothing yet — Claude writes
this once you two have settled the look," if the plan hasn't added one yet: Claude, not the user, writes the prompt,
same as every other picture in this app). Once it exists: the normal picture card — prompt box, Generate, versions,
Approve/Reject. "3-4 options, approve one" needs no new picker: that's just Generate again a few times, step back
with ‹ Earlier version, Use this version on the one that's right, then Approve — the same flow every other picture
in Darkroom already uses, confirmed nothing like a side-by-side option-picker exists anywhere else either. The step
is "done" once that location's still is approved.

### Decision: plan-check gating for the style frame

Mirrored the existing `cardIds`/`lookWaiting` pattern in `server/services/plan-checks/context.ts` exactly, adding
`styleFrameIds`/`styleFrameReady`. Severities, as asked: an **error** on any `kf` (frame) prompt once it's written,
until a style frame exists and is approved (`checkStages` in `shots.ts`); a **warning** only on sheet prompts
(`checkSheets` in `people.ts`) and location/setting prompts (`checkSettings` in `settings.ts`) — the user can still work
ahead of it, same as the existing look-card warning right next to each one. A new `checkStyleFrame` in
`structure.ts` errors if more than one location is ever flagged `styleFrame: true` (there's only ever one "the"
style frame; the user picks among options on its own card, not by juggling several location rows). `styleFrameReady`
defaults to **true** (not blocking) whenever there's no live project at all, matching `lookWaiting`'s own convention
one line above it — a plan-only check (no film behind it yet, e.g. many unit tests, or the MCP validating a brand
new draft before any project exists) has nothing to prove staging against, so it stays silent rather than
permanently failing something that was never trying to exercise this.

Found and fixed two real round-tripping bugs while proving this against the test suite (not band-aids on the test
side — the code was actually dropping the field): `normalize()` in `server/services/projects.ts` rebuilds every
location's fields one by one and never copied `styleFrame` through at all, so it silently vanished the moment any
project was loaded. `mergeFromPage` (the page's own autosave) had the same gap one level up — it didn't carry the
flag through an ordinary save either, which would have quietly un-flagged a film's style frame the next time the user
so much as touched Film settings. Both fixed by copying the field the same way `anchor`/`touchUp` already are.
`still` itself is correctly **never** settable from a page save, new location or old (`mergeFromPage` always keeps
`old.still` or `emptyFrame()` for a brand new one) — approving a picture is the server's own job in `images.ts`, not
something a page save can fabricate, so test fixtures that need an "already approved" style frame write the raw
film doc directly (`test/support/sandbox.js`'s `raw`/`writeRaw`) rather than going through a page save.

### Decision: item 3 (a real finished-film comparison) — blocked, skipped overnight

This worktree is architecturally refused production access (`server/store/target.ts`: "Worktreesrun in test mode...
Real Darkroom runs from the main checkout," and a dev URL that resolves to production's own endpoint is refused
too) — and the overnight rules separately forbid touching the main checkout. I can't read that film's real
shots from here at all, by design, not just by convention. Skipping the real comparison; see the stand-in below and
the morning report for what's needed from the user to actually run the real one.

### Stand-in for item 3: a synthetic old-vs-new comparison (not the real shots)

Since the real comparison is blocked, I built one against synthetic shots instead, to at least prove the mechanism
numerically rather than just assert it. Method: a throwaway git worktree at `69121a1` (the commit right before this
session's own work, i.e. genuinely "the old code," not a hand-edited approximation of it) ran the exact same six
synthetic shots — one per template this session touched (continuation, same-camera, cut-from-end, end-frame,
mid-frame, zoom) — through `composeImage`/`composeEndFrame`/`composeMidFrame`/`composeZoom`, using a representative
~2,740-character style bible (a stand-in for the real figure, not a measurement of that film's actual bible) and,
for the same-camera shot, the same turn/reveal wording s33's own prompt would need ("he turns his head to face the
camera, showing the side the first frame never showed"). This worktree ran the identical shots through the current
code. Both worktrees shared one `node_modules` (symlinked) so only the code under test differed. Result, prompt
character count, old vs. new:

| Template | Old | New | Saved |
|---|---|---|---|
| continuation.md | 4,238 | 1,655 | 2,583 (61%) |
| same-camera.md (s33-style) | 4,136 | 1,532 | 2,604 (63%) |
| cut-from-end.md | 4,236 | 1,643 | 2,593 (61%) |
| end-frame.md | 3,866 | 1,335 | 2,531 (65%) |
| mid-frame.md | 3,796 | 1,272 | 2,524 (66%) |
| zoom.md | 3,770 | 1,087 | 2,683 (71%) |

The reduction comes from both changes together: the style text shrinking from the full bible to `styleLimits` once a
style frame is approved (the bulk of it, since the bible dwarfs everything else in the prompt), and no longer
restating the attached base image's own content as a "Target frame" paragraph. The real numbers for that film
will differ (the actual style bible there isn't ~2,740 characters), but the shape of the result — a large,
consistent cut on every frame prompt, all from text the picture already carried — should hold. This is a
demonstration, not a test; it isn't part of the test suite and nothing here was committed.

(Further decisions and progress notes added below as each piece lands.)

---

## Session 3: a shot field that sends the character/prop sheet with the clip

Status: done.

### Research: fal's actual schemas (read directly, December 2, no paid calls)

- **Kling 3 Pro image-to-video** (`fal-ai/kling-video/v3/pro/image-to-video`, Darkroom's Hero): its schema has an
  `elements` parameter — `list of KlingV3ComboElementInput`, "Elements (characters/objects) to include in the
  video... Reference in prompt as @Element1, @Element2, etc." Each element takes `frontal_image_url` (the main
  view) plus `reference_image_urls` (1-3 additional angles, at least one required), or a `video_url`. **Confirmed
  yes**, alongside `start_image_url`.
- **Kling 4 image-to-video** (`kling/v4/image-to-video`, Darkroom's Acting): its schema has `start_image_url`,
  `middle_image_urls`, `end_image_url`, `multi_prompt`, `duration`, `resolution`, `hdr` — no elements, subject- or
  character-reference parameter of any kind. **Confirmed no.**
- **Price**: neither fal's pricing page nor Kling 3 Pro's own model page mentions a surcharge for sending elements;
  the only pricing variable documented is audio on/off ($0.112/s off, $0.168/s on — Darkroom already sends
  `generate_audio: false`, matching the $0.112 figure already in `server/config.ts`). Decision: **no extra cost**
  for a Hero shot's `clipSheet`.
- Kling 4 Reference-to-video (Reveal, `kling/v4/reference-to-video`) and Kling 4 image-to-video (Acting) are priced
  **identically** in Darkroom's own model list already (`perSecond: 0.157`, `resolutions: {720p: 0.157, 1080p:
  0.235}` on both) — they're the same base model, one with a references input, one without. So routing an Acting
  shot that needs the sheet to Reveal instead **also costs nothing extra.**

This means the brief's "If neither can [take the sheet], route to Reveal and note the cost" branch never had a
cost to note once the research came back: both fallbacks are free. I built it anyway as the honest result of the
research, not what was expected going in — the plan-check warning, the toggle and the playbook both say "same
price" rather than inventing a markup.

### Decision: field name — `clipSheet` (boolean, on the shot)

Short, matches the existing `clipRefs` family (both clip-time reference mechanisms), and reads the way the user
already talks about this ("send the sheet with the clip"). `clipSheet: true` sends the shot's own character and
prop sheets — never a shot's own frame (pose copying, the same risk `clipRefs`'s `shot:` tokens already carry a
warning for) — as an identity reference:

- **Hero**: Kling 3 Pro's own `elements` parameter. `frontal_image_url` and `reference_image_urls` both point at
  the same sheet file (Darkroom has one picture per character/prop sheet, not separate angle shots to split across
  the two fields), referenced in the prompt as `@Element1`, `@Element2`, ….
- **Acting**: Kling 4 has no such parameter, so `shared/clips.ts`'s `modelKey()` reroutes the shot to Reveal
  instead (same price, above) — Reveal already has a reference mechanism (`refsParam`), so the sheets just ride
  along on the exact same `@Image1` preamble `clipRefs` already builds; no new plumbing needed there at all. A
  shot with mid frames still wins over `clipSheet` (mid frames need Kling 4 image-to-video specifically, the only
  model wired to take them) — a rare, documented edge case where a shot with both loses the sheet-reference
  benefit, not the mid frames.
- `routeOf(shot)` itself is untouched (stays "tier-true", same reasoning as the mid-frame override already had):
  only `modelKey()` resolves differently, so the UI's own tier switcher still shows "Acting" as selected, with a
  "(+ sheet)" label noting the swap.

### Decision: the plan-check warning's heuristic (advice only, Hero/Acting only)

A regex heuristic in `shared/clips.ts` (`needsClipSheet`), deliberately simple and over-inclusive — it's a warning
Claude and the user judge, the same philosophy `cameraOnly`/`needsDestination` already use nearby. Fires on: a
turn/roll/spin/swivel/pivot followed by a direction word (to/around/away/back/his/her/its/toward — this excludes a
bare "the camera turns" with nothing after it, though "the camera turns to reveal…" would still match; accepted as
a rare false positive since it's advice, not a block); entering/re-entering/reappearing/emerging; or
walking/stepping/moving/coming toward/closer/pushing in/closing in. Never fires for `noChar`, `insert`, or a still
(nothing to turn, or nothing moving to turn it) — and only shown as a plan-check warning on Hero/Acting specifically,
never on a tier (Standard, Camera, Move, Reveal) where `clipSheet` genuinely does nothing, since warning about a
fix that doesn't exist yet on that tier would be worse than not warning at all.

### Bug found and fixed (same shape as session 2's): `clipSheet` dropped by a page autosave

`test/plan-fields.test.js`'s generic round-trip test caught it immediately: `server/services/projects.ts`'s
`SHOT_FIELDS` pick-list (used by `mergeFromPage`, the page's own autosave) didn't list `clipSheet`, so it would
have silently vanished the next time the user touched a shot in the app. Fixed by adding it to the list, the same fix
shape as the `styleFrame` round-trip bug in session 2, caught faster this time since the existing generic test
already exists and does its job. `normalize()`'s shot builder uses a plain `...s` spread (unlike locations, which
build field-by-field), so it needed no equivalent fix there.

### What I'd still flag

The `needsClipSheet` heuristic is unverified against any real film — it's pattern-matching on English verbs, the
same category of risk `cameraOnly`/`needsDestination` already carry, so false positives/negatives are expected and
it's advice only by design. The reroute to Reveal inherits Reveal's own known jump-cut caveat (`playbook` 6.1): a
clipSheet shot that reroutes there should get the same "check the end and trim in Edit if it still cuts" attention
as any other Reveal take — nothing new, just worth remembering it can now happen without the user explicitly picking
"Reveal" as the tier.
