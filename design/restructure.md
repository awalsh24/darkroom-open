# UI restructure: the brief as decided

The source of truth for the UI restructure (branch `ui-restructure`). It starts from the product brief and
`design/wireframe.html`, corrected where they clashed with what was already agreed. Where this file and the brief
disagree, this file wins. The wireframe shows layout and flow only, never the full feature set: every feature a page
has today stays unless this file says otherwise.

## The goal

You never leave the page you're on to make the thing you just realized you need: a new angle of a location while making
a frame, a new frame between two clips, a last frame to steer the motion.

## Decisions

- **Pages:** Story, Characters, Locations, Frames, Animate, Edit (Export before this restructure), Post.
  - Story is today's Idea and Walkthrough on one page: format, script, song, then the shot list.
  - **Locations**, not "Settings" (agreed earlier: "Settings" clashes with the app's Settings tab).
  - The film's **look** (style picture and look pictures) lives at the top of Characters.
- **Format:** each film is 9:16 or 16:9, chosen at the start on Story. Every thumbnail and preview uses the film's own
  shape. Nothing assumes 9:16.
- **Versions:** nothing is ever deleted. Every generate or paste adds a version; a versions list sets the active one.
  Removing a picture or clip means "no active version": its versions stay. This also covers deleting a clip without
  losing its frame.
- **Approval stays.** A frame is approved before it can be animated, as today. It stops money going on a clip made
  from the wrong frame.
- **Status colors stay, and get clearer.** Today "To review" and "Ready" are both white, and easy to mix up with
  working. Each state gets its own color, used only on status dots, chips and error text (see Visual system).
- **Attaching is obvious.** Every picture a Generate will send shows as a chip with its role: Location, Character,
  Reference, or "Change this picture" (the base). The bin shows what's in use with a strong mark. Start and last frames
  are set from the Animate page or the side panel with clear buttons.
- **Animate keeps everything it has:** model and tier choice, cost, length, voiceover, takes, motion warnings, and the
  last-frame choice "use the next shot's first frame".
- **Out-of-date marks stay** and show on the timeline: a frame made from an older location, a clip made from an older
  frame.
- **Plans keep hand edits.** Shots added, removed or reordered on the timeline survive the next plan. Plans already keep
  added shots in place and remember removed ones (`removed`).

## Open questions (decide after trying Phase 2)

- **Roles on a reference chip.** Built: a click in the bin adds the picture as a reference, and each location chip in
  "Sent with this frame" has a menu to switch its role (Reference, Location, Change this picture). Revisit this once
  it's been tried in practice.
- **Out of date (orange).** Built for pictures (a frame made from an older location or prompt). Decide whether it
  earns its place once it's been tried. Clips can't show it yet (see below).
- **Clicking the bin on Animate** changes the shot's frame references, the same as on Frames, since clips have no
  references of their own. Worth checking it doesn't surprise anyone there.

## Layout (from the wireframe)

- **Asset bin (left), on Frames and Animate:** Locations / Characters switch; items grouped by location or character.
  Click toggles it as a reference on the current shot. Double-click or the hover edit button opens it in the side
  panel. "+ angle" at the end of each group makes a new item in that group and opens it.
- **Shot timeline (bottom), on Frames and Animate:** thumbnails in order, + before, between and after every shot, ✕ on
  hover (asks first if the shot has any picture or clip). Status dots: frame, clip. The selected shot is shared by
  Frames and Animate.
- **Side panel (right):** opens an editor over the page; closing it returns you exactly where you were.
- **Frames center:** large start frame, reference chips, prompt, versions, Generate, Paste image, Copy prompt,
  approve, "Animate this shot →".
- **Animate center:** small start frame (click: Frames, same shot), small last frame or "+ Add last frame" (opens the
  side panel), large clip, motion prompt, versions, Animate, plus everything listed under Decisions. A shot with no
  start frame shows a button to go make it.
- **Characters and Locations pages:** grid by group with the editor beside it. Arriving from the side panel's
  "Open in … page" shows "← Back to Frames · Shot 4". Page, shot and return point live in the URL, so browser Back
  works.
- **Story, Post:** keep what they do. Export became **Edit**: Darkroom's own editor (library, picture, inspector,
  timeline; see DESIGN.md), with the CapCut folder kept as a secondary button.

## Architecture rules

- One `AssetEditor` for the side panel, Locations and Characters, and the last-frame editor (or a shared core).
- Fix at the source; change the data model properly and migrate every film when needed.
- Confirm before changing how films are stored, and before touching generation, paste, export or posting calls. The
  restructure changes nothing that is sent to any API.
- Small commits on `ui-restructure`; `npm run check` and `npm run e2e` pass before each one.

## Phases

0. Safety net: map the code, smoke test (`e2e/smoke.spec.ts`).
1. Data model and shared state: versions everywhere, the address bar. Checkpoint.
2–4. Built together in one pass, then tried end-to-end on the sample film (`projects/ui-sample`): the structure,
   the tokens and base components, and the styling of every page. See "Phases 2 to 4, as built" below.

## Visual system (Phase 3 on)

Framer's dark product UI: black canvas, near-black panels, white text, one sky-blue accent for primary buttons only
(at most one per view). Selection is a white 1.5px outline, never blue.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#000000` | App canvas |
| `--surface-1` | `#0f0f0f` | Sidebars, timeline, panels |
| `--surface-2` | `#181818` | Cards, inputs, thumbnail placeholders |
| `--surface-3` | `#232323` | Hover, raised controls, popovers |
| `--border` | `#2d2d2d` | 1px hairlines |
| `--text-primary` | `#ffffff` | Main text |
| `--text-secondary` | `#a6a6a6` | Labels, metadata |
| `--text-muted` | `#666666` | Hints, placeholders |
| `--accent` | `#0099ff` | Primary buttons only |
| `--accent-hover` | `#0088ee` | Primary button hover |

Status colors are the one exception to "no other colors": status dots, status chips and error text only. Approved
green, needs review yellow, working grey with a rotating loading icon (so it never reads as a still state), failed
red, empty an outline. Out of date is orange: a frame made from an older version of its location, or a clip made from
an older frame (today's "prompt changed / reference changed" banner, shown on the timeline). Decide whether it earns
its place once Phase 2 has been tried in practice.

Inter everywhere (`"cv01","cv05","cv09","cv11","ss03"`), weights 400 and 500, 600 for page titles at most. Type
scale 11 / 12 / 13 / 15 / 20 / 28px; body 13, labels 12 secondary, titles 20 at -0.02em. Radius 6px for controls and
thumbnails, 10px for panels; 4px spacing grid; dense, like an editing tool. No gradients, glows, glass, shadows (except
the side panel's one), emoji or colored section backgrounds. Thumbnails use the film's real shape and are as large as
the layout allows.

## Phase 0: how today's code maps to the target

| Target | Today | Gap |
|---|---|---|
| Shot | `Shot` in `shared/types.ts`: `frame`, `end`, `clip` | none |
| Start frame versions | `Frame.file` plus `Frame.history` (every older file kept on generate, paste and remove) | versions are bare file names: no date, prompt or how it was made |
| Last frame | `Shot.end` (a `Frame`) plus `endFrame`: none, own, or next shot's first frame | none |
| Clip versions | `Clip.takes` with model, cost, prompt, date; `Clip.file` is the active one; "clear" keeps takes | none |
| Location | `Location` with `still` (a `Frame`), `refs`, `set` (the location it's an angle of) | groups are unreliable: some films have angles with no `set` |
| Character | `character` plus `cast`, each with one `sheet` and extra `views` | a new sheet overwrites the old one: no versions |
| Prop | `props`, one `sheet` | same: no versions |
| Look | `styleRef`, plus locations marked `anchor` | some films' look pictures aren't marked `anchor`, so they show as locations |
| References on a shot | `Shot.refs` (extra pictures); location, characters and props are sent by role (`refPlan` in `GenBar`) | already one plan; the page shows it in two places (backlog: "Reference pictures" vs "Sent with") |
| Shot order, insert, remove | Walkthrough + and drag (`reorder.ts`), delete asks first, plans keep order and `removed` | reuse as is |
| Selected shot | per-tab UI state in `web/js/store.ts`, not in the URL | move page, shot and return point into the URL |
| Statuses | empty, working, review, approved, plus stale banners | colors only |

## Phase 1, as built

1. **Versions everywhere.** Location pictures, first frames and last frames hold one `versions` list (file, when, how,
   prompt) in place of the bare `history`; the item's `file` is the active one. Character, cast and prop sheets have
   `versions` too, and sheets replaced before this change were found on disk by their file names. Removing a picture
   keeps every version. Old films come forward on load, nothing dropped: checked against counts taken beforehand.
   Two saves in the same second no longer overwrite each other. Tests: `test/versions.test.js`.
2. **The address bar** (`shared/route.ts`): `#/<film>/<step>?shot=<id>&back=<step>:<id>`. Frames and Animate share
   the selected shot; moving between steps adds a Back entry, picking a shot doesn't; a reload or link lands in the same
   place. Tests: `test/route.test.js`, `e2e/route.spec.ts`.
3. **Dropped from the proposal:** location groups need no stored change (they come from the existing `set` link, and
   ungrouped angles are dragged into a group by hand); some films' `look-` pictures are real locations several shots
   use, so they stay as they are.
4. **Clips** already kept every take with model, cost, prompt and date, so they didn't change.

Nothing in Phase 1 changes what is sent to fal or Gemini.

## Phases 2 to 4, as built

- **Shell:** the seven steps across the top (no side rail; every step can be opened at any time), the film bar under
  it. Frames and Animate fill the window; the other pages scroll.
- **Frames:** bin | shot | timeline. The shot shows its start frame large with its versions, "Sent with this frame"
  (every picture the next Generate sends, each with its role, removable, location roles switchable, captions on extra
  references), the prompt, Generate (the one blue button), Paste image, the last frame (small; opens in the side
  panel), and "Animate this shot →". All of the old card's tools stay: approve, small fix, crop, upload, base picture,
  zoom, set map note, style reference.
- **Animate:** the same bin and timeline; start and last frame small above the clip (start opens Frames on that shot
  with a way back; last frame opens in the side panel, or "+ Add last frame"); the clip large; everything Animate had
  (model, tier, cost, length, voiceover, motion warnings, takes, matte notes, rough cut, generate all). A shot with no
  start frame says so and links to Frames.
- **Side panel:** `AssetEditor` for a location, last frame, character or prop; "+ New angle", "Open in … page →"
  with the back banner, Esc or ✕ to close.
- **Locations and Characters pages:** a grid by group with the same `AssetEditor` beside it. Characters starts with the
  Look (style bible, clip look line, look pictures), then the film's design: the model per tier with its price per
  second, the clip avoid list and the shot styles.
- **Story:** the script, then the shots (add, move, delete, edit every field, the story label too), format and song as
  before. The film's plants (what's planted, the shot that sets it up, the later shot that pays it off) sit between the
  timeline and the shots.
- **Paste:** Cmd+V anywhere outside a text box puts a copied picture where you're working (the panel, else the shot
  on Frames, else the item selected on Locations or Characters); "Paste image" buttons do the same.
- **Checked by clicking through** the sample in test mode (`tools/sample-film.ts`): 39 steps across every page
  passed, no page errors, the Generate and Animate buttons stay put while work runs, the page itself never scrolls
  under Frames or Animate. Screens at 1440, 1024, 768 and 390 wide.

## What still needs follow-up (no button yet)

1. **Look pictures.** No button to make a new look picture (a location marked as a look test); the plan adds them.
2. **"Must stay the same" for a character** (`anchors`) shows but can't be edited on the page.
3. **Clips out of date.** A take doesn't record which start frame it was made from, so a clip can't be marked orange
   when its frame changes. Needs takes to save the frame they used (a storage change: confirm first).
4. ~~Export to the browser's downloads~~: not needed now that the cut happens on Edit.
5. ~~A shot's story fields from Frames~~: tier, seconds, action and voiceover are edited on Frames too.
6. **Plans:** writing or rewriting the whole shot list from a script stays a separate, scripted step (`make_plan.py`), by design.
7. **Character sheets and views are made in the Gemini app** and pasted in; there's no Generate for them, by design.
