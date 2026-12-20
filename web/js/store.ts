// The page's state. The project comes from the server and is saved back (debounced) when you edit text.
// Anything that creates or changes files goes through a server call, which returns the updated project.
import { put, post, get, BUILD } from "./api.js";
import { toast } from "./util.js";
import { saveQueue } from "./saveQueue.js";
import type { Film, Kind, Location, Picture, Frame, ItemId, Shot } from "../../shared/types.js";
import {
  formatHome,
  formatRoute,
  HOME_PAGES,
  SHOT_STEPS,
  type HomePage,
  type Place,
  type Route,
} from "../../shared/route.js";
import { stepIndex, stepKey } from "../../shared/steps.js";
import { isMidKind, midIndexOf, type MidKind } from "../../shared/clips.js";
import type { Batch } from "./workspace/progress.js";
import type { Draft } from "./workspace/walkDraft.js";

export interface ExportResult {
  folder: string;
  files: string[];
  missing?: number[];
  placeholders?: number[];
  ffmpeg?: boolean;
}

interface PageState {
  project: Film | null;
  health: ReturnType<typeof JSON.parse> | null;
  projects: { id: string; title: string }[];
  busy: Set<string>;
  batches: Record<string, Batch>;
  jobs: unknown[];
  confirm: string | null;
  geminiKit: unknown;
  planReady: { ready?: string | null; summary?: string; overrides?: string[] } | null;
  openPanels: Set<string>;
  exportResult: ExportResult | null;
  view?: string | null;
  shot: string | null; // the selected shot, shared by Frames and Animate
  back: Place | null; // where "Back" returns to after a detour to another step
  panel: PanelTarget | null; // what the side panel is editing, over Frames or Animate
  pick: Record<string, string>; // the item selected on the Locations and Characters pages
  viewing: string | null; // the view open in the studio, "<owner>:<owner id>:<view id>"
  walkthrough: boolean; // the walkthrough is open over the page (the film bar's Walkthrough button)
  playOpen: boolean; // ▶ Play is open over the page (every page's top bar)
  walkDraft: Draft | null; // the Walkthrough's edits, held apart from the film (never autosaved) until Save
  walkAsk: boolean; // the Walkthrough is asking "Close without saving?"
  filmSettings: "general" | "style" | "models" | "budget" | null; // the Film settings page showing, while it's open
  postDialogOpen: boolean; // the Post dialog is showing, from clicking "Post it" until it's closed
  reviewFilter: boolean; // the bottom strip's "N to review" is on: every strip shows only what still needs review
  [key: string]: unknown;
}

// Something the shared editor (AssetEditor) can open: a location picture, a shot's last frame, a character sheet or
// a prop sheet.
export type PanelTarget = { kind: "loc" | "end" | "char" | "prop" | MidKind; id: string };

export const state: PageState = {
  project: null, // the open project (server copy plus your unsaved edits)
  health: null, // server build, keys, models
  projects: [], // list for the picker
  busy: new Set(), // "kf:3", "loc:patio", "write:shots" ... while a request is running
  batches: {}, // "fill:kf", "clips" ...: a "do them all" run while it starts and its jobs run (workspace/progress.ts)
  jobs: [], // clip jobs from the server
  confirm: null, // which inline confirm is showing
  geminiKit: null, // { key, prompt, copied, files }: Copy for Gemini, open over the page after a Copy prompt
  planReady: null, // { ready, summary }: Claude wrote a newer plan than this film has loaded
  openPanels: new Set(), // expanded folds
  exportResult: null,
  shot: null,
  back: null,
  panel: null,
  pick: {},
  viewing: null,
  walkthrough: false,
  playOpen: false,
  filmSettings: null,
  walkDraft: null,
  walkAsk: false,
  postDialogOpen: false,
  reviewFilter: false,
};

const listeners: (() => void)[] = [];
export const subscribe = (fn: () => void) => listeners.push(fn);
export const render = () => listeners.forEach(fn => fn());

// The open film. Every page runs after boot has loaded one.
export const P = () => state.project as Film;
// A plan newer than the one this film has loaded, if Claude wrote one.
export function readyPlan(p: Film) {
  const fromServer = p.meta?.plan as PageState["planReady"];
  const r = state.planReady || (fromServer?.ready ? fromServer : null);
  return r && r.ready && r.ready !== p.planVersion ? r : null;
}
export const assetUrl = (rel?: string | null) => (rel ? `/projects/${P().id}/assets/${rel}` : "");
export const openPlay = () => {
  state.playOpen = true;
  render();
};
export const closePlay = () => {
  state.playOpen = false;
  render();
};
export const shotById = (id: ItemId) => P().shots.find(s => String(s.id) === String(id)) as Shot;
export const locById = (id: ItemId) => P().locations.find(l => l.id === id) as Location;
export const prevShot = (s: Shot) => {
  const i = P().shots.indexOf(s);
  return i > 0 ? P().shots[i - 1] : null;
};
export const nextShot = (s: Shot) => {
  const i = P().shots.indexOf(s);
  return i >= 0 && i < P().shots.length - 1 ? P().shots[i + 1] : null;
};
// kind: "loc" (a setting), "kf" (a shot's first frame), "end" (a shot's own last frame) or "mid0"/"mid1"/"mid2"
// (one of its middle frames).
export const target = (kind: Kind, id: ItemId): { item: Picture; frame: Frame } =>
  kind === "loc"
    ? { item: locById(id), frame: locById(id).still }
    : {
        item: shotById(id),
        frame:
          kind === "end" ? shotById(id).end : isMidKind(kind) ? shotById(id).mid[midIndexOf(kind)] : shotById(id).frame,
      };

// ---------- saving your edits ----------
let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function edit(fn: (p: Film) => void, { rerender = false }: { rerender?: boolean } = {}) {
  fn(P());
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 600);
  if (rerender) render();
}
// One save at a time, each sending the page as it is when that save starts (saveQueue.ts).
const save = saveQueue(async () => {
  const p = state.project;
  if (!p) return;
  try {
    const r = await put(`/api/projects/${p.id}`, strip(p));
    mergeServer(r.project);
    render(); // new costs and anything else the server worked out
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
});
export function flush() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  return save();
}
const strip = (p: Film) => {
  const { meta, ...rest } = p;
  return rest;
};

// Take the server's copy, but keep text you typed after the request went out.
// Where you are in the app (step, selected clip, open panels) belongs to this tab, never to the server's copy:
// otherwise another tab, or Claude's browser, moves you to its page when any action returns.
function mergeServer(serverP: Film) {
  const mine = state.project;
  if (mine && mine.id === serverP.id) serverP = { ...serverP, ui: mine.ui };
  if ((saveTimer || save.hasWaiting()) && mine) {
    // more typing is still to be saved (its timer hasn't fired, or its save waits behind this one): keep the page's
    // text fields, or this older answer would put back text he has already changed
    state.project = {
      ...serverP,
      script: mine.script,
      style: mine.style,
      budget: mine.budget,
      ui: mine.ui,
      title: mine.title,
      captions: mine.captions,
      // The list itself (what's in it, what order) is this tab's: it may have added or removed one since the
      // request this answer is for went out, and a shot he just removed must not come back because an unrelated
      // answer (someone else's edit, or a clip finishing elsewhere) still carries the server's older list. Each
      // item's file-backed fields still come from the server, matched by id; one the server doesn't know about yet
      // (just added here) keeps what it has locally until its own save lands.
      shots: mine.shots.map(m => {
        const s = serverP.shots.find(x => x.id === m.id);
        return s ? { ...s, ...pickText(m) } : m;
      }),
      locations: mine.locations.map(m => {
        const l = serverP.locations.find(x => x.id === m.id);
        return l ? { ...l, name: m.name, desc: m.desc, prompt: m.prompt, map: m.map, sheetRefs: m.sheetRefs } : m;
      }),
      props: (mine.props || []).map(m => {
        const x = (serverP.props || []).find(y => y.id === m.id);
        return x ? { ...x, name: m.name, desc: m.desc, sheetPrompt: m.sheetPrompt, sheetRefs: m.sheetRefs } : m;
      }),
      character: {
        ...serverP.character,
        name: mine.character.name,
        desc: mine.character.desc,
        sheetPrompt: mine.character.sheetPrompt,
        sheetRefs: mine.character.sheetRefs,
        views: (mine.character.views || []).map(m => {
          const v = (serverP.character.views || []).find(x => x.file === m.file);
          return v ? { ...v, caption: m.caption } : m;
        }),
      },
      cast: (mine.cast || []).map(m => {
        const c = (serverP.cast || []).find(x => x.id === m.id);
        return c
          ? {
              ...c,
              name: m.name,
              desc: m.desc,
              sheetPrompt: m.sheetPrompt,
              sheetRefs: m.sheetRefs,
              views: (m.views || []).map(w => {
                const v = (c.views || []).find(x => x.file === w.file);
                return v ? { ...w, caption: v.caption } : w;
              }),
            }
          : m;
      }),
    };
  } else state.project = serverP;
}
const pickText = (s: Shot) => ({
  label: s.label,
  vo: s.vo,
  action: s.action,
  cam: s.cam,
  prompt: s.prompt,
  motion: s.motion,
  zoomNote: s.zoomNote,
  zoom: s.zoom,
  base: s.base,
  endFrame: s.endFrame,
  tier: s.tier,
  dur: s.dur,
  loc: s.loc,
  mapCam: s.mapCam,
  mapSubj: s.mapSubj,
  props: s.props,
  locUse: s.locUse,
  contRef: s.contRef,
  insert: s.insert,
  noChar: s.noChar,
  touchUp: s.touchUp,
  look: s.look,
  chars: s.chars,
  endChars: s.endChars,
  endPrompt: s.endPrompt,
  ends: s.ends,
  refs: s.refs,
});

// Run a server action: mark busy, save pending edits, take the returned project, show errors.
// optimistic: a change to P() applied at once, before the request resolves, for a result you already know (an
// approve, a reject) — so the page reflects it right away instead of waiting on the round trip. Must run (and
// render) before the await below, not after: flush() queues behind another action's own pending save (saveQueue.ts)
// and can take a while, and the whole point of optimistic is that the button doesn't sit there through that wait
// (it used to, because this ran after flush() resolved instead of before it started). The request's
// own answer still lands on top once it's back; a failure discards it the normal way, by reloading the server's copy.
export async function act<T>(
  key: string | null,
  fn: () => Promise<T>,
  { quiet = false, optimistic }: { quiet?: boolean; optimistic?: () => void } = {},
): Promise<T | null> {
  if (key && state.busy.has(key)) return null;
  if (key) state.busy.add(key);
  optimistic?.();
  render();
  await flush();
  try {
    const r = await fn();
    const project = (r as { project?: Film } | null)?.project;
    if (project) mergeServer(project);
    return r;
  } catch (e) {
    if (!quiet) toast(e instanceof Error ? e.message : String(e), { error: true });
    if (P()) await reload().catch(() => {});
    return null;
  } finally {
    if (key) state.busy.delete(key);
    render();
  }
}

export async function reload() {
  const r = await get(`/api/projects/${P().id}`);
  mergeServer(r.project);
  return r;
}

// Where you are lives in the address bar (shared/route.ts): moving to a step adds a Back entry, picking a shot or
// opening the app only rewrites the current one.
// On a Home page the address names that page; in the Studio it names the film's place.
export const isHome = (view?: string | null): view is HomePage =>
  (HOME_PAGES as readonly string[]).includes(view || "");

export function syncUrl(mode: "push" | "replace" = "replace") {
  const p = P();
  if (!p) return;
  const hash = isHome(state.view)
    ? formatHome(state.view)
    : formatRoute({ film: p.id, step: stepKey(p.ui.step), shot: state.shot, back: state.back });
  if (location.hash !== hash) history[mode === "push" ? "pushState" : "replaceState"](null, "", hash);
}

// Land where an address points (browser Back, or opening a link). The film is already open.
export function applyRoute(r: Route) {
  state.view = null;
  state.panel = null;
  if (SHOT_STEPS.includes(r.step)) state.shot = r.shot; // other steps don't write it, so keep the one remembered
  state.back = r.back;
  const step = stepIndex(r.step);
  if (P().ui.step !== step)
    edit(p => {
      p.ui.step = step;
      p.ui.max = Math.max(p.ui.max, step);
    });
  render();
}

// fromUrl: the address already says this film (Back, or a link), so it isn't written again.
export async function openProject(id: string, { fromUrl = false } = {}) {
  const switching = !!state.project && state.project.id !== id;
  const r = await get(`/api/projects/${encodeURIComponent(id)}`);
  state.project = r.project;
  if (switching) {
    state.shot = null;
    state.back = null;
    state.panel = null;
  }
  if (!fromUrl) syncUrl(switching ? "push" : "replace");
  try {
    localStorage.setItem("darkroom.project", id);
  } catch {}
  if (r.planApplied) toast(`Loaded the shot list and prompts from plan ${r.planApplied}.`);
  return r;
}

export const projectPost = (path: string, body?: unknown) => post(`/api/projects/${P().id}${path}`, body);

// Typing in the film's own text boxes. An emptied name box means the film is untitled again ("Untitled film 2" for the
// folder untitled-film-2), and the film picker follows the name.
export function setFilmField(field: "title" | "script", typed: string) {
  let value = typed;
  if (field === "title") {
    if (!value.trim()) {
      const n = /^untitled-film-(\d+)$/.exec(P().id);
      value = n ? `Untitled film ${n[1]}` : "Untitled film";
    }
    const x = state.projects.find(y => y.id === P().id);
    if (x) x.title = value;
  }
  edit(
    p => {
      p[field] = value;
    },
    { rerender: true },
  );
}

// Leaving the page: send pending edits with keepalive so the request survives the tab closing.
// keepalive bodies are capped (about 64 KB), so very large projects fall back to a normal save.
export function flushOnExit() {
  if (!saveTimer || !state.project) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const body = JSON.stringify(strip(state.project));
  const url = `/api/projects/${state.project.id}`;
  if (body.length < 60000)
    fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Darkroom-Build": BUILD },
      body,
      keepalive: true,
    }).catch(() => {});
  else put(url, strip(state.project)).catch(() => {});
}

// A settings change you can take back: snapshot the shot fields it might touch, apply, offer Undo.
const UNDO_FIELDS = ["tier", "lastTier", "endFrame", "endSource", "motion", "camLocked", "cam", "endPrompt", "dur"];
export function undoable(label: string, fn: (p: Film) => void) {
  const before = P().shots.map(s =>
    Object.fromEntries([["id", s.id], ...UNDO_FIELDS.map(k => [k, (s as unknown as Record<string, unknown>)[k]])]),
  );
  edit(fn, { rerender: true });
  toast(label, {
    undo: () => {
      edit(
        p => {
          for (const b of before) {
            const s = p.shots.find(x => x.id === b.id);
            if (s) Object.assign(s, b);
          }
        },
        { rerender: true },
      );
      toast("Undone.");
    },
  });
}
