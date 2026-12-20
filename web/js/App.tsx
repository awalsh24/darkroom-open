// The frame around every page. Two places: Home looks across all films (Films, Schedule, Analytics, Settings)
// under its own bar; the Studio is one film, with "Darkroom" back to Home, the film's name, its steps and the budget.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { sizeOf } from "/shared/format.js";
import { get } from "./api.js";
import { money } from "./util.js";
import { flush, isHome, render, state, syncUrl } from "./store.js";
import { useFilm, useStore } from "./react/useFilm.js";
import { PlanBanner } from "./components/PlanBanner.js";
import { FilmSettings, openFilmSettings } from "./components/filmSettings/FilmSettings.js";
import { ConfirmDialog } from "./ui/ConfirmDialog.js";
import { Lightbox } from "./ui/Lightbox.js";
import { RejectDialog } from "./ui/RejectDialog.js";
import { CopySheet } from "./components/studio/CopySheet.js";
import { PostDialog } from "./steps/post/PostDialog.js";
import { budgetOf, pctOf } from "./budget.js";
import { WalkthroughOverlay, openWalkthrough } from "./workspace/WalkthroughOverlay.js";
import { openPlay } from "./store.js";
import { go } from "./navigate.js";
import type { Film } from "../../shared/types.js";
import type { HomePage } from "../../shared/route.js";
import * as story from "./steps/story.js";
import * as styleFrame from "./steps/styleFrame.js";
import * as look from "./steps/look.js";
import * as locations from "./steps/locations.js";
import * as frames from "./steps/frames.js";
import * as animate from "./steps/animate.js";
import * as editStep from "./steps/edit.js";
import * as postStep from "./steps/post.js";
import * as exportStep from "./steps/export.js";
import * as films from "./tabs/films.js";
import * as schedule from "./tabs/schedule.js";
import * as analytics from "./tabs/analytics.js";
import { Making, openMaking } from "./tabs/making.js";
import * as settings from "./tabs/settings.js";

interface Tab {
  Page: ComponentType;
  open?: () => void;
}
interface Step {
  Page: ComponentType;
  title: string;
  done: (p: Film) => boolean;
  key?: string;
}
type Health = (typeof state)["health"];

// Home's sections, along the top of Home only. Schedule and Analytics need publishing; Making needs data
// collection. With both off, core is left with Films and Settings.
function tabsFor(h: Health): [HomePage, string, Tab][] {
  const tabs: [HomePage, string, Tab][] = [["films", "Films", films]];
  if (h?.publishing) tabs.push(["schedule", "Schedule", schedule], ["analytics", "Analytics", analytics]);
  if (h?.dataCollection) tabs.push(["making", "Making", { Page: Making, open: openMaking }]);
  tabs.push(["settings", "Settings", settings]);
  return tabs;
}
// The last step is Post with publishing on (today's behavior), or a plain Export step without it.
const CORE_STEPS = [story, look, locations, styleFrame, frames, animate, editStep];
function stepsFor(h: Health): Step[] {
  return h?.publishing ? [...CORE_STEPS, postStep] : [...CORE_STEPS, exportStep];
}
// These fill the window (bin, shot, timeline; Edit's editor). The other steps are pages that scroll.
const WORKSPACE = new Set(["locations", "style", "frames", "animate", "characters", "edit"]);

// Open a Home page. push: a click adds it to browser Back; an address that already says it (Back, a reload) doesn't.
export function openTab(name: HomePage, { push = true } = {}) {
  state.view = name;
  state.confirm = null;
  state.panel = null;
  syncUrl(push ? "push" : "replace");
  tabsFor(state.health)
    .find(x => x[0] === name)?.[2]
    .open?.();
  render();
  window.scrollTo({ top: 0 });
}

// Home's bar: "Darkroom" on the left, the sections in the middle. On a narrow window the sections scroll sideways.
function HomeBar() {
  const { health: h, view } = useStore();
  const mode = h?.mock ? "Test mode: nothing is spent" : h?.gemini ? `Images: ${h.models.image}` : "No Gemini key yet";
  return (
    <header className="homebar">
      <button className="brand" onClick={() => openTab("films")} aria-label="Darkroom: all films">
        <b>Darkroom</b>
        <span id="modeLine" title={h?.fal ? "Video: fal connected" : "Video: add FAL_KEY to .env"}>
          {mode}
        </span>
      </button>
      <nav className="tabs" id="tabs" aria-label="Sections">
        {tabsFor(h).map(([k, n]) => (
          <button key={k} onClick={() => openTab(k)} aria-current={k === view ? "page" : undefined}>
            {n}
          </button>
        ))}
      </nav>
    </header>
  );
}

function Steps({ film: p }: { film: Film }) {
  const steps = stepsFor(useStore().health),
    step = Math.min(p.ui.step || 0, steps.length - 1),
    row = useRef<HTMLOListElement>(null);
  // On a phone the steps are one scrolling row: keep the current step in view.
  useEffect(() => {
    const list = row.current,
      cur = list?.querySelector("[aria-current]")?.parentElement;
    if (list && cur && list.scrollWidth > list.clientWidth)
      list.scrollLeft = cur.offsetLeft - (list.clientWidth - cur.offsetWidth) / 2;
  }, [step]);
  return (
    <ol className="steps" id="steps" ref={row} aria-label="Steps">
      {steps.map((s, i) => (
        <li key={s.title}>
          <button
            className={s.done(p) ? "is-done" : undefined}
            onClick={() => go(i)}
            aria-current={i === step ? "step" : undefined}
          >
            <span className="n">{i + 1}</span>
            <span>{s.title}</span>
            {s.done(p) && <span className="sr-only">, done</span>}
          </button>
        </li>
      ))}
    </ol>
  );
}

async function goHome() {
  await flush();
  openTab("films");
}

// What's spent, and a small meter: its track is the budget, solid fill what's spent, a lighter fill the rough cost
// still to come. Orange once the two together pass the budget. It only shows; the budget is set in Film settings.
function Meter({ film: p }: { film: Film }) {
  const b = budgetOf(p),
    detail = `${money(b.spent)} spent · about ${money(b.ahead)} more to finish · ${money(b.cap)} budget${b.over ? " (over)" : ""}`;
  return (
    <div className={`meter ${b.over ? "is-over" : ""}`} title={detail} role="img" aria-label={`Budget: ${detail}`}>
      <small>Spent</small>
      <b>{money(b.spent)}</b>
      <span className="meter-track" aria-hidden="true">
        <u style={{ width: `${pctOf(b.spent + b.ahead, b.cap)}%` }}></u>
        <i style={{ width: `${pctOf(b.spent, b.cap)}%` }}></i>
      </span>
    </div>
  );
}

// The bar's icons: drawn, so both come out the same size whatever the font.
const PlayIcon = () => (
  <svg className="tool-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M4.5 2.8v10.4L13 8z" fill="currentColor" />
  </svg>
);
const GearIcon = () => (
  <svg
    className="tool-icon"
    viewBox="0 0 24 24"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

// ▶ Play, loaded only once it's actually opened — along with the rest of the Edit module its canvas pipeline
// reuses, so no page pays the bundle cost of Play until someone clicks it.
function LazyPlay({ film }: { film: Film }) {
  const [Comp, setComp] = useState<ComponentType<{ film: Film }> | null>(null);
  useEffect(() => {
    let live = true;
    import("./workspace/Play.js").then(m => live && setComp(() => m.Play));
    return () => {
      live = false;
    };
  }, []);
  return Comp && <Comp film={film} />;
}

// The Studio's bar, two rows: the film and its tools on top (Walkthrough, Film settings, the budget), the seven
// steps centered under them. "Darkroom" goes back to Films.
function Topbar({ film: p }: { film: Film }) {
  const { filmSettings, playOpen } = useStore();
  return (
    <header className="topbar" id="topbar">
      <div className="studio-row">
        <div className="proj">
          <button className="brand" onClick={goHome} title="All films">
            <b>Darkroom</b>
          </button>
          <span className="film-name" title={p.title}>
            {p.title}
          </span>
        </div>
        <div className="studio-tools">
          <button className="tool-btn" onClick={openPlay} aria-label="Play" title="Play the film as it stands">
            <PlayIcon /> <span className="tool-word">Play</span>
          </button>
          <button
            className="tool-btn"
            onClick={openWalkthrough}
            aria-label="Walkthrough"
            title="Every shot in order, as it stands: words, voiceover, frame and clip"
          >
            <PlayIcon /> <span className="tool-word">Walkthrough</span>
          </button>
          <button
            className="tool-btn"
            onClick={() => openFilmSettings()}
            aria-haspopup="dialog"
            aria-label="Film settings"
            title="Name, frame, style, models and budget"
          >
            <GearIcon /> <span className="tool-word">Film settings</span>
          </button>
          <Meter film={p} />
        </div>
      </div>
      <Steps film={p} />
      {filmSettings && <FilmSettings film={p} page={filmSettings} />}
      {playOpen && <LazyPlay film={p} />}
    </header>
  );
}

function Content({ film: p }: { film: Film }) {
  const { view: tab, health: h } = useStore(),
    away = isHome(tab),
    steps = stepsFor(h),
    step = steps[Math.min(p.ui.step || 0, steps.length - 1)],
    // A deep link to a tab an add-on being off has removed (e.g. #/making) falls back to Films, not a crash.
    tabs = tabsFor(h),
    Page = away ? (tabs.find(x => x[0] === tab)?.[2] ?? tabs[0][2]).Page : step.Page;
  const ws = !away && WORKSPACE.has(step.key || "");
  return (
    <main
      className={away ? `content tab-${tab}` : `content step-${step.key || "page"} ${ws ? "is-workspace" : ""}`}
      id="view"
    >
      <Page />
    </main>
  );
}

export function App() {
  const p = useFilm(),
    { view } = useStore();
  const away = isHome(view);
  // Frame shape for every picture and player on the page follows the film's format.
  const fmt = p ? sizeOf(p) : null;
  useLayoutEffect(() => {
    document.body.classList.toggle("away", away);
    if (!fmt) return;
    document.documentElement.style.setProperty("--ar", fmt.css);
    document.body.classList.toggle("vertical", fmt.h > fmt.w);
  }, [away, fmt]);
  if (!p) return null;
  if (away)
    return (
      <div className="app">
        <HomeBar />
        <Content film={p} />
        <ConfirmDialog />
        <Lightbox />
        <RejectDialog />
      </div>
    );
  return (
    <div className="app">
      <div className="main">
        <Topbar film={p} />
        <PlanBanner />
        <Content film={p} />
        <WalkthroughOverlay />
        <CopySheet />
        <PostDialog />
        <ConfirmDialog />
        <Lightbox />
        <RejectDialog />
      </div>
    </div>
  );
}

// Look for a new plan every few seconds while this tab is open.
export async function pollPlan(id: string) {
  try {
    const r = await get(`/api/projects/${id}/plan-status`);
    const was = state.planReady?.ready;
    state.planReady = r?.ready ? r : null;
    if (state.planReady?.ready !== was) render();
  } catch {
    /* the server may be restarting */
  }
}
