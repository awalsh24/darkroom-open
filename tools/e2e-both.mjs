// npm run e2e: the on-mode suite (today's defaults) and the off-mode suite (both add-on switches off) each run and
// report in full, neither skipped by the other failing. Exits non-zero if either does.
import { spawnSync } from "node:child_process";

const run = args => spawnSync("npx", ["playwright", "test", ...args], { stdio: "inherit" }).status ?? 1;

const on = run([]);
const off = run(["--config=playwright.off.config.ts"]);
process.exit(on || off);
