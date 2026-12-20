# Architecture

Node 22 with TypeScript (`server/` and `shared/` are done; `web/js` moves with React), and a browser page served by Vite. The whole page is one React tree, mounted once in `web/js/main.tsx`; each step's `Page` reads the store through `useFilm`. Run `npm run check` for formatting, types, code checks and tests. The server owns files and money; the page owns text and choices.

## Layout

```
server/
  index.ts            HTTP server: /api, project assets, the web page (lib/page.js). Clears stale work at start.
  config.ts           .env loading, the model list, prices, paths. The only place a model id, price, limit or trait lives.
  routes.ts           Every API route, one line each, calling a service.
  schemas.ts          What each route accepts. Bad input is refused here with a plain message.
  lib/outside.ts      What the paid services must send back, checked where it arrives.
  lib/                http (router, JSON, ranged file serving), fsx (atomic JSON writes, slugs),
                      retry (backoff on 408/429/5xx; timeouts are reported, not repeated), log (request logs).
  providers/          One file per outside service. Knows HTTP, nothing about films.
    gemini.ts         text, json, image (draws pictures, describes a character sheet, drafts captions). Test-mode answers.
    fal.ts            upload, run (queue submit → poll → download), interpolate (RIFE frame interpolation),
                      videoToAudio (Mirelo SFX 2.0 / MMAudio v2: video-conditioned foley, feature 12).
    elevenlabs.ts     voices, speak/speakWithWords (voiceover), dialogueWithTimestamps (one call, split by speaker),
                      soundEffect (effect/room beds), transcribe. FAKE lets test mode place one real call to verify a key.
    mock.ts           test-mode PNG.
  prompts/
    compose.ts        THE place requests are assembled: reference order and roles, prompt body,
                      style bible, format line, motion prompt, negative prompt, end frame.
    templates.js      {{var}} and {{#var}}…{{/var}} over prompts/*.md, re-read on every call.
  services/           What the app does. Each takes a project id and returns the updated project.
    projects.ts       load, normalize, save (page fields merged over server fields), per-project lock, spend.
    images.ts         generate / fix / zoom / copy / upload / approve / restore, location refs, character sheet.
    video.ts          clip jobs in the background, billed length, resume after a restart. No automatic check or retry.
    publish.ts        Post step: posts through Buffer, hosted on Cloudinary, settles posts a restart cut off.
    final.ts          the film's final video. postcopy.js makes a 1080p copy when a file is too big to post.
    matte.ts          swaps a character's key color for an exact fill, keeping originals.
    analytics.ts      post stats from Buffer.
    plans.ts          Claude's plan.json: status for the Load banner, what it changes, apply (with the edit snapshot).
    exporter.ts       the fallback CapCut folder and the animatic, async ffmpeg.
    editor.ts         the Edit step: timeline (edit.json), media library, voiceover/dialogue/sound-effect/foley
                      drafts, ties, track roles, the sound pass (get_sound/run_sound_pass/place_sound_at_frame/
                      check_sound), approve/reject/flag, clip interpolation, render to the final video.
shared/
  types.ts            What a film is made of: Film (incl. `sound`), Shot, Frame, Clip, Location (`ambience`/
                      `sceneAmbience`), Character (`ttsVoice` - the user's alone, set only through the Edit page's
                      Voice tab, never a plan field) and the rest.
  edit.ts             The Edit timeline's own types and pure functions: Track/EditItem, ripple/split/trim/reorder,
                      tie/untie, normalizeEdit (the one chokepoint that cleans up after every change).
  frames.ts           Start-from rules used by both server and page, so they always agree.
  plan-fields.ts      Every field a plan may use: read by the loader, the page save and the plan check.
mcp/
  tools.ts            Every tool's name, schema and handler - the tool list Claude actually sees.
  http.ts             Serves /mcp (server/index.ts imports this), for Claude Desktop through bridge.mjs.
  server.ts           The same tools over stdio: `npm run mcp`, for Claude Code or anything else allowed to read the folder.
  bridge.mjs          What Desktop actually launches (outside Downloads, which macOS keeps it out of): passes
                      its stdin messages to the running Darkroom's /mcp and writes the answer back to stdout.
  draft.ts            The film plan Claude builds (projects/<film>/_work/draft.json): one item at a time, checked
                      by the same plan check Darkroom uses, published as plan.json only with zero errors.
  follow.ts           Makes the draft follow what the user did to the film's shots since the plan they last loaded.
  install.ts          `npm run mcp:install`: copies bridge.mjs out to Claude Desktop and adds it to its config.
prompts/              Editable text: guide.md (the prompting rules), image/, video/, writer/.
web/
  index.html, styles.css
  js/main.tsx         Starts the app; handles dropped files, keys and the background checks.
  js/App.tsx          The frame: tabs, step rail, film bar, and the page.
  js/store.ts         State, debounced saves, act() for server calls (busy, errors, merge).
  js/react/           useFilm (how a page reads the store), and shared form pieces.
  js/components/      The frame card, generate bar, pickers, set map, card header, frame actions.
  js/steps/           One file per step, each exporting Page, title and done. Bigger steps have a folder.
  js/tabs/            Films, Schedule, Analytics, Settings.
test/                 node --test: rules, composition, billing, routes, and paid paths on a throwaway folder.
e2e/                  Playwright: the app in Chrome, in test mode, on a throwaway film.
```

## Rules the code keeps

- **Code changes pick themselves up.** `npm start` runs `server/index.ts` under tsx's `--watch-path`, covering `server/`,
  `shared/`, `prompts/` and `mcp/` - edit a tool in `mcp/tools.ts` and the running Darkroom restarts and serves it, same
  as a change under `server/`. (`npm run mcp:install`'s copy of `mcp/bridge.mjs` is the one piece that doesn't: it's a
  static proxy to Darkroom's own `/mcp`, so it never needs rebuilding or reinstalling for a tool change.) A restart
  always runs `clearStaleWork()` first, putting back anything a job in flight left "working" - the same safety a crash
  or a manual restart already relies on, not something this adds.
- **One composer.** Copy prompt, Generate, Update image and Animate all call `compose.ts`, so what you copy is what is sent.
- **Assets are never overwritten.** Files are named by stable shot id plus a timestamp. History is a list; restoring is free.
- **Field ownership.** The page saves text and choices; the server keeps file-backed fields (frames, clips, spend, refs). A page save can never erase an image.
- **Money checks happen on the server** (`assertBudget`) before every paid call, and every charge goes to `ledger.jsonl`.
- **Errors stay visible.** A failed generation is stored on the card until the next attempt, instead of a toast that disappears.
- **Prompts are data.** Templates and the guide live in `prompts/` and can be tuned without touching code.

## Adding a model

Add it to `FAL.models` in `config.ts` (id, start/end parameter names, billable durations, price per second) and map a tier to it. Nothing else needs to change; the page reads prices and billed lengths from `meta.clipPlans`.
