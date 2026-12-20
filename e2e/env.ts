// Where this checkout's browser tests run: a port and a throwaway folder of its own, worked out from the checkout's
// path, so several worktrees can run `npm run e2e` at once without sharing a server or a test film.
// DARKROOM_E2E_PORT and DARKROOM_E2E_DIR override them.
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hash = createHash("sha1").update(checkout).digest();
const MAIN_PORT = 4790;
const PORT_RANGE = 200;

export const E2E_PORT = Number(process.env.DARKROOM_E2E_PORT) || MAIN_PORT + (hash.readUInt16BE(0) % PORT_RANGE);
export const E2E_ROOT = process.env.DARKROOM_E2E_DIR || `/tmp/darkroom-e2e-${hash.toString("hex").slice(0, 8)}`;
// The schema the browser tests and their server share on the Neon dev branch (server/store/target.ts).
export const E2E_SCHEMA = process.env.DARKROOM_E2E_SCHEMA || `e2e_${hash.toString("hex").slice(0, 8)}`;
