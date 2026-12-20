// Same API as sandbox.js, but for the few tests that need real Postgres: the Neon dev branch, left untouched here, in
// this file's own schema (dropped when it ends, same as every unit test).
import { prepareEnv, setupSandbox } from "./sandbox-shared.js";

prepareEnv();
const api = await setupSandbox();

export const { root, film, ledger, raw, writeRaw, shot } = api;
