// "← Back to Frames · Shot 4": shown after a detour from one step to another, so one click returns to the exact step
// and shot. The way back is in the address bar too, so browser Back does the same.
import { STEP_KEYS, STEP_NAMES } from "/shared/steps.js";
import { render, state, syncUrl } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { Button, IconButton } from "../ui/Button.js";
import { goBack } from "./actions.js";

export function BackBanner() {
  const p = useFilm(),
    { back } = useStore();
  if (!back) return null;
  const name = STEP_NAMES[STEP_KEYS.indexOf(back.step)],
    n = back.shot ? p.shots.findIndex(s => String(s.id) === back.shot) + 1 : 0;
  return (
    <div className="back-banner" role="navigation" aria-label="Way back">
      <Button onClick={goBack}>
        ← Back to {name}
        {n > 0 ? ` · Shot ${n}` : ""}
      </Button>
      <IconButton
        label="Dismiss"
        onClick={() => {
          state.back = null;
          syncUrl("replace");
          render();
        }}
      >
        ✕
      </IconButton>
    </div>
  );
}
