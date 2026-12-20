# Darkroom design rules

How Darkroom looks, for anyone changing a page. The values live in `web/styles/tokens.css`; the shell, workspace and
base components in `web/styles/app.css`; older page styles in `web/styles.css` read the same tokens. The layout
decisions are in `design/restructure.md`.

## Direction

Framer's dark product UI: a black canvas, near-black panels, white text and one sky-blue accent. The pictures and clips
bring the color; the interface stays out of their way. Dense, like an editing tool.

## Color

- Surfaces: `--bg` #000 for the canvas, `--surface-1` #0f0f0f for the bin, timeline and panels, `--surface-2` #181818 for
  cards, inputs and empty thumbnails, `--surface-3` #232323 for hover and raised controls. Hairlines are `--border`.
- Text: `--text-primary` white, `--text-secondary` #a6a6a6 for labels, `--text-muted` #666 for hints.
- **Blue (`--accent`) is for primary buttons only, at most one per view**: Generate, Animate, Export, or the one action
  that comes next (Approve this take). Everything else is secondary (`--surface-3`) or ghost (text only).
- **Selection is white**, never blue: a 1.5–2px white outline on the selected shot, location or tile, white text on
  the current step.
- **Status colors are the only other colors**, used only on status dots, status chips and error text:
  green approved, yellow needs review, grey with a turning arrow while working, red failed, orange out of date, an
  outline when empty. A still shot (no clip) is a small outlined square.

## Type

Inter (self-hosted from `@fontsource-variable/inter`) with `"cv01","cv05","cv09","cv11","ss03"`. Weights 400 and 500,
600 for page titles at most. Sizes: 11, 12, 13, 15, 20, 28px. Body 13px; labels 12px in the secondary color; page
titles 20px at -0.02em.

## Shape and space

Radius 6px for controls and thumbnails, 10px for panels. Spacing on a 4px grid (`--space-1` to `--space-8`).
Thumbnails use the film's own shape (`--ar`, 9:16 or 16:9) and are as large as the layout allows.

## Don'ts

No gradients, glows, glass, drop shadows (except the side panel's one), emoji, colored section backgrounds, extra
accent colors, big rounded cards with heavy padding, or centered hero layouts.

## Components

`web/js/ui/`: `Button` (primary, secondary, ghost), `IconButton` (a symbol with a label read aloud and shown on hover),
`Surface`, `Tabs`, `TextArea`, `Select`, `Thumbnail`, `Chip`, `StatusDot`, `StatusChip`. New pages build from these.
Any picture you make (location, last frame, character sheet, prop sheet) is edited with `AssetEditor`, wherever it shows.

**Same buttons, same place, every editor.** Every editor (location, last frame, character, prop, and a shot on Frames)
has the same three parts:
- **The action row:** `EditorActions`, first in the right-hand column on a page and first at the top of the side panel. Paste
  comes first, then that editor's own buttons (+ New angle, Open in … page, Animate this shot →), then Delete at the far right.
  Delete is always there; when something can't be deleted (the lead), it shows disabled with the reason on hover.
- **The picture:** the versions list above it, and the review row under it: ✓ Approve (or Approved and Unapprove) on the left,
  Upload image and the picture's other tools on the right.
- **What makes it:** the prompt and Copy prompt, Generate, and the editor's own fields.

Never add a button to one editor in a spot the others don't use. Put it in the shared part.

**Edit.** The editor follows CapCut's layout so a video editor's hands already know it: the library (Media, Audio, Text,
Voice) on the left at the bin's width, the picture in the middle, the selected clip's settings on the right, the
timeline along the bottom. One primary button, Export to Post, at the right of the bar. The timeline's toolbar is text
buttons with their keys on hover, Delete at its far right. Clip colors tell kinds apart (video blue, picture violet,
text amber, audio green), muted, so the pictures still lead; selection is the white outline. Nothing in the bars moves
when clips are selected, playing or saving (`e2e/edit.spec.ts` checks). Its styles live in `web/styles/edit.css`.

## Motion

Only transform, opacity and color, 120–220ms. The side panel slides in; the working dot turns. All of it stops when
the system asks for reduced motion.
