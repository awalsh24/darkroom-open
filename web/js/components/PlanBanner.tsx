// Claude wrote a newer plan: say what it changes and load it with one click. Plans never land on their own, so what
// you copy or approve is always what you see. It sits right under the steps row, so it's the first thing seen on any
// step, and takes its own room there instead of covering the page.
import { useLayoutEffect, useRef } from "react";
import { useFilm, useStore } from "../react/useFilm.js";
import { act, P, projectPost, readyPlan, render, state } from "../store.js";
import { toast } from "../util.js";

async function loadPlan(replace = false) {
  const r = await act("plan", () => projectPost("/plan/apply", { replace }));
  if (r) {
    const v = P().planVersion;
    state.planReady = null;
    state.confirm = null;
    toast(`Loaded plan ${v}.`);
  }
}

// The pages that fill the window (Frames, Animate, Edit…) size themselves from --plan-h, so the banner's height is
// taken off them, set before the first paint and kept as the text wraps.
function useBannerHeight(shown: boolean) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current,
      root = document.documentElement.style;
    if (!shown || !el) return;
    const set = () => root.setProperty("--plan-h", `${el.offsetHeight}px`);
    set();
    const watch = new ResizeObserver(set);
    watch.observe(el);
    return () => {
      watch.disconnect();
      root.removeProperty("--plan-h");
    };
  }, [shown]);
  return box;
}

export function PlanBanner() {
  const p = useFilm(),
    state = useStore(),
    r = readyPlan(p),
    box = useBannerHeight(!!r);
  if (!r) return null;
  const busy = state.busy.has("plan"),
    overrides = r.overrides || [];
  if (state.confirm === "loadReplace")
    return (
      <div className="plan-banner" role="status" ref={box}>
        <span>
          <b>Load and replace my edits?</b> This will overwrite:
          <ul>
            {overrides.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ul>
        </span>
        <div className="actions">
          <button className="btn sm primary" onClick={() => loadPlan(true)} disabled={busy}>
            {busy ? (
              <>
                <span className="spin"></span> Loading…
              </>
            ) : (
              "Load anyway"
            )}
          </button>
          <button
            className="btn sm"
            onClick={() => {
              state.confirm = null;
              render();
            }}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  return (
    <div className="plan-banner" role="status" ref={box}>
      <span>
        <b>Claude updated the plan</b> ({r.ready}): {r.summary || ""}. Load it before copying or approving anything.
      </span>
      <div className="actions">
        <button className="btn sm primary" onClick={() => loadPlan(false)} disabled={busy}>
          {busy ? (
            <>
              <span className="spin"></span> Loading…
            </>
          ) : (
            "Load it"
          )}
        </button>
        {!!overrides.length && (
          <button
            className="btn sm"
            onClick={() => {
              state.confirm = "loadReplace";
              render();
            }}
            disabled={busy}
          >
            Load and replace my edits
          </button>
        )}
      </div>
    </div>
  );
}
