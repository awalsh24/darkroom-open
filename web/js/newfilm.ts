// Starting the next film is one click on Films: an untitled, blank film, opened in the Studio. It's renamed on Films, and
// its Story step can copy the look and character from a chosen film.
import { toast } from "./util.js";
import { state, flush } from "./store.js";
import { openStudio } from "./navigate.js";
import { get, post } from "./api.js";

export async function startNewFilm() {
  try {
    await flush();
    const p = await post("/api/projects", {});
    state.projects = (await get("/api/projects")).projects;
    state.accounts = null;
    state.ready = null;
    state.exportResult = null;
    await openStudio(p.id);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
}
