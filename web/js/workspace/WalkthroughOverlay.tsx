// The Walkthrough, over any page (the film bar's button): every shot in order with its words, voiceover and the picture
// or clip as it stands, all editable, the same list as Story. Its edits are held until Save (walkHold.ts);
// Esc or ✕ closes it and leaves you where you were, asking first when there is something unsaved.
import { useEffect } from "react";
import { fmtT } from "../util.js";
import { P } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { newShot } from "../components/reorder.js";
import { ShotList } from "../steps/walkthrough.js";
import type { ShotEdits } from "../components/ShotFields.js";
import { Button, IconButton } from "../ui/Button.js";
import {
  answerClose,
  draft,
  hasUnsaved,
  heldShots,
  holdAdd,
  holdChange,
  holdDelete,
  requestClose,
  saveWalkthrough,
} from "./walkHold.js";

export { openWalkthrough } from "./walkHold.js";

const HELD_EDITS: ShotEdits = {
  change: (s, change) => holdChange(s.id, change),
  add: after => {
    const shots = heldShots(),
      near = after === "" ? shots[0] : shots.find(s => String(s.id) === after),
      p = P();
    // Its number is new to the film and to the draft, so it never takes a number deleted here or elsewhere.
    holdAdd(after, newShot({ ...p, shots: [...p.shots, ...draft().shots] }, near?.loc || null));
  },
  remove: s => holdDelete(s),
  leave: then => requestClose(then),
};

function UnsavedPrompt() {
  return (
    <div className="confirm walk-ask" role="alertdialog" aria-label="Unsaved changes">
      <span>You have unsaved changes. Close without saving?</span>
      <Button variant="primary" onClick={() => answerClose("save")} autoFocus>
        Save
      </Button>
      <Button onClick={() => answerClose("discard")}>Don't save</Button>
      <Button variant="ghost" onClick={() => answerClose("cancel")}>
        Cancel
      </Button>
    </div>
  );
}

function useWalkKeys(open: boolean, asking: boolean, dirty: boolean) {
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (asking) return answerClose("cancel");
      const a = document.activeElement as HTMLElement | null;
      if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return a.blur();
      requestClose();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [open, asking]);
  // Held edits live only in this tab, so leaving or reloading it with some unsaved asks the browser's question first.
  useEffect(() => {
    if (!open || !dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [open, dirty]);
}

export function WalkthroughOverlay() {
  const p = useFilm(),
    { walkthrough, walkAsk } = useStore(),
    dirty = walkthrough && !!p && hasUnsaved();
  useWalkKeys(walkthrough, walkAsk, dirty);
  if (!walkthrough || !p) return null;
  const shots = heldShots(),
    held = { ...p, shots },
    total = shots.reduce((a, s) => a + (+s.dur || 0), 0),
    frames = shots.filter(s => s.frame.file).length,
    clips = shots.filter(s => s.tier !== "still" && s.clip.file).length;
  return (
    <div className="walk-over" role="dialog" aria-modal="true" aria-label="Walkthrough" data-modal>
      <header className="walk-bar">
        <div className="walk-title">
          <h2>Walkthrough</h2>
          <span className="note">
            {shots.length} shots · {fmtT(total)} · {frames} with a frame · {clips} with a clip
            {dirty ? " · Unsaved changes" : ""}
          </span>
        </div>
        <div className="walk-actions">
          <Button
            variant={walkAsk ? "secondary" : "primary"}
            onClick={saveWalkthrough}
            disabled={!dirty}
            title="Save the changes made here"
          >
            Save
          </Button>
          <IconButton label="Close (Esc)" onClick={() => requestClose()}>
            ✕
          </IconButton>
        </div>
      </header>
      {walkAsk && <UnsavedPrompt />}
      <div className="walk-body">
        <ShotList film={held} edits={HELD_EDITS} />
      </div>
    </div>
  );
}
