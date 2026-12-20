// Moving between steps, and from Home into a film's Studio.
import { edit, flush, openProject, render, state, syncUrl } from "./store.js";
import type { Place } from "../../shared/route.js";

const LAND_TIMES = [0, 120, 400, 900],
  LAND_GAP = 12,
  FLASH_MS = 2200;

// anchor: an element id on the target step to scroll to (e.g. a shot's card), so links land on the right thing.
// shot: select this shot on arrival. back: where the new step's "Back" returns to (none unless given).
export function go(
  step: number,
  anchor?: string,
  { shot, back = null }: { shot?: string | null; back?: Place | null } = {},
) {
  state.view = null;
  edit(p => {
    p.ui.step = step;
    p.ui.max = Math.max(p.ui.max, step);
  });
  state.panel = null; // the side panel belongs to the page it was opened on
  if (shot !== undefined) state.shot = shot;
  state.back = back;
  state.confirm = null;
  syncUrl("push");
  render();
  if (!anchor) return window.scrollTo({ top: 0 });
  // Pictures above the card keep loading and push it down, so land a few times, below the sticky bars.
  const land = () => {
    const el = document.getElementById(anchor),
      bar = document.querySelector(".topbar");
    if (!el) return;
    window.scrollTo({
      top: el.getBoundingClientRect().top + window.scrollY - (bar ? bar.getBoundingClientRect().bottom : 0) - LAND_GAP,
    });
    el.classList.add("flash");
  };
  LAND_TIMES.forEach(t => setTimeout(land, t));
  setTimeout(() => document.getElementById(anchor)?.classList.remove("flash"), FLASH_MS);
}

// Pick the shot Frames and Animate show. It replaces the address rather than adding to Back.
export function selectShot(id: string | number | null) {
  state.shot = id == null ? null : String(id);
  if (state.viewing?.startsWith("kf:")) state.viewing = null; // another shot opens on its start frame
  syncUrl("replace");
  render();
}

// Open a film in the Studio, at the step it was left on. Browser Back returns to where you were (Films).
export async function openStudio(id: string): Promise<void> {
  await flush();
  state.view = null;
  state.confirm = null;
  state.panel = null;
  await openProject(id, { fromUrl: true });
  syncUrl("push");
  render();
  window.scrollTo({ top: 0 });
}
