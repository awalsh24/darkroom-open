// The browser tests' view of the test server's database: the same schema on the Neon dev branch as the server
// (E2E_SCHEMA), so a test can seed a film and read back what the page saved. Set before the store's config loads.
import { E2E_ROOT, E2E_SCHEMA } from "./env.js";

process.env.DARKROOM_PROJECTS = E2E_ROOT;
process.env.DARKROOM_DB_SCHEMA = E2E_SCHEMA;
process.env.DARKROOM_MOCK = "1"; // the test process is test mode too, like its server
const store = await import("../server/store/films.js");

export const { listFilmRows, readFilmDoc, readEditDoc, removeFilmRows, replaceFilmDoc } = store;
const records = await import("../server/store/records.js");
export const { listOutcomes } = records;
export const { listEvents } = await import("../server/store/events.js");
