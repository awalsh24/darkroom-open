// Starts the app: loads the film, shows the page, and handles what isn't tied to one page (dropped files, keys, the
// background checks).
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import { CapturePage } from "./capture/CapturePage.js";
import { bindPaste } from "./workspace/paste.js";
import { get, post, BUILD } from "./api.js";
import { $, toast } from "./util.js";
import { startEvents, track, watchPlace } from "./events.js";
import { applyRoute, flushOnExit, openProject, P, reload, render, state, subscribe } from "./store.js";
import { App, openTab, pollPlan } from "./App.js";
import { bindFitList } from "./components/fitList.js";
import { bindReorder } from "./components/reorder.js";
import { uploadInto, uploadShotRef } from "./components/frameActions.js";
import { uploadCharacter, uploadPropSheet, uploadPropSheetRef, uploadSheetRef } from "./steps/characters.js";
import { uploadLocSheetRef } from "./steps/frames/Settings.js";
import { uploadView } from "./components/studio/viewActions.js";
import { loadSource } from "./steps/idea.js";
import { keydown as animateKeys, uploadEnd } from "./steps/animate.js";
import { uploadFinal } from "./steps/post.js";
import { stepKey } from "/shared/steps.js";
import { parseHome, parseRoute } from "/shared/route.js";
import { applySavedStripHeight } from "./workspace/stripSize.js";
import { applySavedEditTlHeight } from "./editor/tlSize.js";
import { applySavedEditInsWidth, applySavedEditLibWidth } from "./editor/panelSize.js";
import type { Kind } from "../../shared/types.js";

// Drops: onto an image card, a location's reference area, or the character sheet. Anywhere else is ignored
// so a missed drop never opens the image in the browser and leaves the app.
const isFileDrag = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
const clearDrop = () => document.querySelectorAll(".dragover").forEach(x => x.classList.remove("dragover"));
const zoneOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>("[data-drop]");

window.addEventListener("dragover", e => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  clearDrop();
  zoneOf(e)?.classList.add("dragover");
});

async function dropFile(zone: string, f?: File) {
  if (zone === "source") return loadSource(f);
  if (zone === "character" || zone.startsWith("character:")) return uploadCharacter(f, zone.split(":")[1]);
  // A view: onto the row, a new one; onto an open view's picture, into it. "view:<owner>:<id>:<view id>".
  if (zone.startsWith("charview:")) return uploadView("char", zone.slice(9), f);
  if (zone.startsWith("view:")) {
    const [, owner, id, viewId] = zone.split(":");
    return uploadView(owner as "char" | "loc", id, f, viewId);
  }
  if (zone.startsWith("prop:")) return uploadPropSheet(zone.slice(5), f);
  if (zone.startsWith("xref:")) return uploadView("loc", zone.slice(5), f);
  if (zone.startsWith("locref:")) return uploadLocSheetRef(zone.slice(7), f);
  if (zone.startsWith("sheetref:")) return uploadSheetRef(f, zone.slice(9));
  if (zone.startsWith("propref:")) return uploadPropSheetRef(zone.slice(8), f);
  if (zone.startsWith("end:")) return uploadEnd(zone.slice(4), f);
  if (zone.startsWith("shotref:")) return uploadShotRef(zone.slice(8), f);
  if (zone === "final") return uploadFinal(f);
  const [kind, id] = zone.split(":");
  return uploadInto(kind as Kind, id, f);
}

window.addEventListener("drop", async e => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  clearDrop();
  const zone = zoneOf(e)?.dataset.drop;
  if (!zone) return toast("Drop it onto one of the drop boxes.");
  await dropFile(zone, e.dataTransfer?.files[0]);
  render();
});

// Up and down arrows move between shots on Animate. Never while typing.
document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement as HTMLElement).tagName)) return;
  const p = P();
  if (!p || state.view || stepKey(p.ui.step) !== "animate") return;
  if (animateKeys(e)) e.preventDefault();
});

// Product events: where he is, and what he presses. Never typed text.
startEvents({
  build: BUILD,
  context: () => {
    const p = P();
    return { film: p?.id ?? null, step: p ? state.view || stepKey(p.ui.step) : null, shot: state.shot };
  },
});
subscribe(watchPlace);

bindReorder();
bindPaste();
bindFitList(subscribe);

// ---------- background checks ----------
setInterval(() => {
  const p = P();
  if (p && !document.hidden) pollPlan(p.id);
}, 5000);

interface Job {
  status: string;
}
const jobs = () => state.jobs as Job[];
let polling = false;
async function pollJobs() {
  if (polling || !P()) return;
  polling = true;
  try {
    const before = jobs().filter(j => j.status === "running").length;
    const r = await get(`/api/projects/${P().id}/jobs`);
    const was = jobs() as { shotId: string; status: string }[];
    state.jobs = r.jobs;
    // A clip the page was watching has finished (or failed): that's when the page sees it end.
    for (const j of r.jobs as { shotId: string; status: string }[])
      if (j.status !== "running" && was.some(w => w.shotId === j.shotId && w.status === "running"))
        track("generation_finished", { kind: "clip", data: { ok: j.status === "done", shotId: String(j.shotId) } });
    const running = jobs().filter(j => j.status === "running").length;
    if (running || before) {
      await reload();
      render();
    }
  } catch {
    /* the server may be restarting */
  } finally {
    polling = false;
  }
}
setInterval(() => {
  if (jobs().some(j => j.status === "running")) pollJobs();
}, 3000);

// ---------- start ----------
function showBanner(text: string) {
  const b = $("#banner");
  b.textContent = text;
  b.hidden = false;
}

async function boot() {
  try {
    state.health = await get("/api/health");
  } catch (e) {
    showBanner(e instanceof Error ? e.message : String(e));
    return;
  }
  if (state.health.build !== BUILD)
    showBanner(
      `Darkroom was updated. ${state.health.build > BUILD ? "Refresh this page" : "Restart the server in Terminal (Ctrl+C, then npm start)"} to use the new version.`,
    );
  state.projects = (await get("/api/projects")).projects;
  if (!state.projects.length) {
    const p = await post("/api/projects", { title: "My first film" });
    state.projects = [{ id: p.id, title: p.title }];
  }
  // An address naming a film and step (a reload, or a link) wins over the film this browser last had open.
  const route = parseRoute(location.hash),
    linked = route && state.projects.some(x => x.id === route.film) ? route : null;
  let id: string | null = linked ? linked.film : null;
  if (!id)
    try {
      id = localStorage.getItem("darkroom.project");
    } catch {}
  if (!state.projects.some(x => x.id === id)) id = state.projects[0].id;
  // A film is always loaded behind Home, so opening Darkroom on Films costs nothing extra.
  await openProject(id as string, { fromUrl: true });
  state.jobs = (await get(`/api/projects/${P().id}/jobs`)).jobs;
  // Darkroom opens on Films; an address naming a film's place, or a Home page, wins.
  if (linked) applyRoute(linked);
  else openTab(parseHome(location.hash) || "films", { push: false });
}

// Browser Back and Forward: land where that address says: a Home page, or a film's place (opening that film first).
window.addEventListener("popstate", async () => {
  const home = parseHome(location.hash);
  if (home && P()) return openTab(home, { push: false });
  const r = parseRoute(location.hash);
  if (!r || !P() || !state.projects.some(x => x.id === r.film)) return;
  if (r.film !== P().id) await openProject(r.film, { fromUrl: true });
  applyRoute(r);
});

window.addEventListener("pagehide", flushOnExit);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushOnExit();
});

// The phone's own tiny page (a QR code's link): skip the whole app, never load the film list, nothing to boot.
const captureToken = new URLSearchParams(location.search).get("capture");
if (captureToken) {
  createRoot($("#root")).render(<CapturePage token={captureToken} />);
} else {
  applySavedStripHeight();
  applySavedEditTlHeight();
  applySavedEditLibWidth();
  applySavedEditInsWidth();
  createRoot($("#root")).render(<App />);
  boot();
}
