# Darkroom

> _Demo video/GIF goes here._

A local tool for making AI-animated short films: story → characters → locations → frames → clips → cut on Edit → Export.

Each film is a project folder under `projects/`. Darkroom runs on your machine, but it isn't offline: it calls Gemini
(images, checks, captions) and fal (video clips), and ElevenLabs too if you set it up (voiceover/SFX on Edit); every
film's data lives in whatever Postgres database you point `DATABASE_URL` at (a free Neon or Supabase project is
enough to start); and, only if you turn on `DARKROOM_PUBLISHING` and set it up, posting goes through Buffer and
Cloudinary. Nothing else leaves your machine.

## Start

```
npm start
```

Then open http://localhost:4747. Needs Node 22.12 or newer. The first time, and after updates, run `npm install`.

**On your phone:** run `npm run phone` instead of `npm start`. Terminal prints a private link (`http://<your Mac's address>:4747/?key=…`); open it on your phone while it's on the same Wi-Fi. The link sets a cookie so the phone stays allowed; other devices on the network get nothing. Keep the link private. Normal `npm start` only answers this Mac.

`npm run mock` starts it in test mode: every button works, nothing is sent to Gemini or fal and nothing is charged.

## Keys

Create a file named `.env` in this folder (copy `env.example`):

```
DATABASE_URL=...     # any Postgres (a free Neon or Supabase project is fine)
DATABASE_URL_DEV=...  # a second database, for npm run mock and the tests, so they never touch real film data
GEMINI_API_KEY=...   # images, character sheet descriptions, captions
FAL_KEY=...          # video clips
ELEVENLABS_API_KEY=... # voiceover on Edit (optional; ElevenLabs → your profile → API Keys)
```

Restart the server after changing `.env`.

## Costs (defaults)

| What | Model | Price |
|---|---|---|
| Image | Gemini image model | about $0.034 each |
| Clip, Standard | Seedance 1 Pro Fast, 1080p | about $0.05/s, bills the real length (2–12s) |
| Clip, Standard with an end frame | Kling 2.5 Turbo Pro | $0.07/s, bills 5s or 10s |
| Clip, Hero | Kling 3 Pro | $0.112/s, bills 3–15s |
| Clip, Acting | Kling 4 | $0.157/s at 720p, $0.235/s at 1080p, bills 3–30s |
| Still | none | free |

Set `FAL_FAST_RESOLUTION=720p` in `.env` to halve the Standard price (about $0.02/s).

You watch and approve every take. A clip is never regenerated on its own.

The top bar shows what you have spent and roughly what is left to spend. Nothing that costs money runs over the budget cap.

## A new film

1. Click **+ New film** in the top bar.
2. Ask Claude to write `projects/<name>/plan.json`. A banner offers **Load** when a new plan is ready; plans never apply on their own.
3. Go through the steps in order. Each step has one main button, and anything that spends money asks first.
4. **Edit** cuts the film in Darkroom: CapCut's layout and keys (Space, ⌘B, Q/W, ⌫, ⌘Z; `Shortcuts` lists them all),
   music, text, transitions, camera moves, and voiceover with ElevenLabs.
5. **Export** renders the cut into the film's final video, and offers it as a download. It also writes
   `projects/<name>/exports/<name>_<time>/` with every shot as its own file, in case you'd rather cut it in CapCut
   or elsewhere.

Posting straight to TikTok, Instagram and YouTube (captions, scheduling, stats) is there too, behind
`DARKROOM_PUBLISHING` in `.env` — turn it on and a **Post** step replaces Export, with **Schedule** and
**Analytics** added to the top bar. It's not covered here; see `server/config.ts` for what it needs.

Install ffmpeg (`brew install ffmpeg`): exporting from Edit, the CapCut folder and saving the animatic as an MP4 all use it.

## Borrowed from studio pipelines

- **Set map** (Settings, under each location): a top-down floor plan. Drag in the landmarks (stairs, pool, door), then for each shot place the camera, aim it, and place him. The app adds a sentence to that shot's key frame and last frame prompts ("the stairs are on the left side of the frame") and warns when a landmark jumps sides between two shots in a row.
- **Animatic** (Key frames → Play animatic; Animate → Play rough cut): every key frame held for its shot's length, with the song or a voiceover file from your computer. Approved clips play in place of their key frames. Save as MP4 writes it to the project's `exports/` folder. Free.
- **Pose to pose**: action shots (walks, reaches, opens, punches) get a nudge on the Animate page to use "Animate to a last frame", so the model fills in between two poses it can see.
- **More views of him** (Character): side, back and expression pictures, sent with every key frame for his identity. Make them in the Gemini app for free and drop them in (crop off the sparkle mark first).

## Sections

The bar along the top: **Create** (the steps for the film you're on) and **Films** (every film as a card; open one
to keep working) are always there, with **Settings** (which services are set up, connected accounts, folders) at
the end. **Schedule** and **Analytics** only show with `DARKROOM_PUBLISHING` on.

## Where things are

```
projects/<name>/project.json   the film: shots, prompts, approvals (written by the app; not in git)
projects/<name>/plan.json      shot list and prompts written by Claude (optional)
projects/<name>/assets/        every image and clip ever made, never overwritten
projects/<name>/logs/          every request sent to Gemini or fal, for debugging
projects/<name>/ledger.jsonl   every charge (not in git)
prompts/                       prompt templates and the prompting guide (edit without restarting)
```

See `docs/architecture.md` for how the code is laid out and `docs/claude-playbook.md` for how a film is run.

## Tests

```
npm run check              # formatting, types, code checks and the full unit suite
npm run test:quick -- <files>  # just the unit tests you're working on, e.g. test:quick -- test/store.test.js
npm run e2e                 # clicks through the app in Chrome, on a throwaway film, workers in parallel
```

Unit tests each run on their own in-process Postgres (PGlite), not the network, so `test:quick` on a single file
starts in about a second. `test/db-close.test.js` and `test/roles.test.js` are the exception: they run against
`DATABASE_URL_DEV` itself, as a check that the real thing still behaves the way PGlite stands in for it.
