// Film settings: what holds for the whole film, opened from ⚙ in the Studio bar on any step. A panel over the
// right side with its pages listed down the left: General, Style, Models, Budget. Changes on every page are held
// together until "Apply changes", which shows only while something really differs from the film; a dot marks each
// page with a change. ✕, Esc or a click outside cancels them all.
import { useEffect, useState } from "react";
import { picturesMade } from "/shared/plan-fields.js";
import { render, state } from "../../store.js";
import type { Film } from "../../../../shared/types.js";
import { apply, changedPages, draftOf, PAGES, type Draft, type PageKey } from "./draft.js";
import { General } from "./General.js";
import { Style } from "./Style.js";
import { Models } from "./Models.js";
import { Budget } from "./Budget.js";

const LAST = "darkroom.filmSettingsPage";
const isPage = (v: unknown): v is PageKey => PAGES.some(x => x.key === v);
function lastPage(): PageKey {
  try {
    const v = localStorage.getItem(LAST);
    return isPage(v) ? v : "general";
  } catch {
    return "general";
  }
}
function remember(page: PageKey) {
  try {
    localStorage.setItem(LAST, page);
  } catch {
    // Remembering the page is only a convenience.
  }
}

// Open the panel, on a given page or the one last shown. state.filmSettings is the page while it's open.
export function openFilmSettings(page?: PageKey) {
  state.filmSettings = page || lastPage();
  render();
}
export function closeFilmSettings() {
  state.filmSettings = null;
  render();
}

export function FilmSettings({ film: p, page: start }: { film: Film; page: PageKey }) {
  const saved = draftOf(p),
    [draft, setDraft] = useState<Draft>(saved),
    [page, setPage] = useState<PageKey>(start),
    dirty = changedPages(draft, saved),
    changed = dirty.size > 0;
  const change = (d: Partial<Draft>) => setDraft(x => ({ ...x, ...d }));
  const go = (k: PageKey) => {
    setPage(k);
    remember(k);
  };
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closeFilmSettings();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  const props = { draft, change, film: p };
  return (
    <>
      <div className="fs-scrim" onClick={closeFilmSettings} aria-hidden="true" />
      <aside className="fs-panel" role="dialog" aria-modal="true" aria-labelledby="fs-title">
        <header className="fs-head">
          <h2 id="fs-title">Film settings</h2>
          <button
            className="fs-close"
            onClick={closeFilmSettings}
            aria-label={changed ? "Cancel changes and close" : "Close film settings"}
            title={changed ? "Cancel changes" : "Close"}
          >
            ✕
          </button>
        </header>
        <div className="fs-main">
          <nav className="fs-nav" aria-label="Film settings pages">
            {PAGES.map(x => (
              <button
                key={x.key}
                type="button"
                className={`fs-nav-item ${page === x.key ? "on" : ""}`}
                aria-current={page === x.key ? "page" : undefined}
                aria-label={dirty.has(x.key) ? `${x.name}, changed` : undefined}
                onClick={() => go(x.key)}
              >
                {x.name}
                {dirty.has(x.key) && <span className="fs-dot" aria-hidden="true" />}
              </button>
            ))}
          </nav>
          <div className="fs-body">
            {page === "general" && <General {...props} made={picturesMade(p)} current={saved.format} />}
            {page === "style" && <Style {...props} />}
            {page === "models" && <Models {...props} />}
            {page === "budget" && <Budget {...props} />}
          </div>
        </div>
        {changed && (
          <footer className="fs-foot">
            <button
              className="btn primary"
              onClick={() => {
                apply(draft, saved);
                closeFilmSettings();
              }}
            >
              Apply changes
            </button>
          </footer>
        )}
      </aside>
    </>
  );
}
