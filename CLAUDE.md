# Darkroom

Read only the playbook section (docs/claude-playbook.md) your task needs.

- Three layers: the engine never names a look, story or film; the film plan holds every creative choice; each model's limits live on the model list in `server/config.ts`.
- The final cut is human: AI never makes edit decisions.
- Build plans only through the Darkroom MCP; never hand-edit plan.json or draft.json; don't change Darkroom's code while setting up a film.
- Only real Darkroom in the main checkout touches production; unit tests run on their own in-process Postgres, and `npm run mock`, the browser tests and every worktree use the `dev` branch.
- Never restart mid-job: check for clips with status "working" before changing `server/`.
- No band-aid fixes; fix root causes. When something fails, fix the cause in the engine; propose a playbook change instead of adding one.
- Ask open questions up front (e.g. camera height and placement per shot) rather than guess.
- Claude writes all scripts, prompts and motion text; Gemini only draws images.
- While working, run only the affected tests; `npm run check` before each commit; full `npm run e2e` once before merge.

Work directly on main for small changes; when a branch is needed, it targets main and is deleted after merge. Never stack branches.
