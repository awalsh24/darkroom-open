// A shot's story fields (tier, seconds, what happens, voiceover): one set of controls for the shot cards on Story and
// the Walkthrough, and for the shot on Frames, so an edit means the same thing wherever it's made.
import { edit, shotById } from "../store.js";
import { NumberField } from "../react/fields.js";
import { addFrame } from "./reorder.js";
import { MAX_SHOT_SECONDS, MIN_SHOT_SECONDS } from "../../../shared/clips.js";
import type { Shot, Tier } from "../../../shared/types.js";

// "camera", "move" and "reveal" — explicit only, picked here or by a plan, never by
// Darkroom on its own.
export const TIERS: Record<Tier, string> = {
  still: "Still",
  standard: "Standard",
  hero: "Hero",
  acting: "Acting",
  camera: "Camera (H3 Max)",
  move: "Move (H3 Max)",
  reveal: "Reveal (Kling 4 + references)",
};
const MIN_SECONDS = MIN_SHOT_SECONDS,
  MAX_SECONDS = MAX_SHOT_SECONDS;

// How the shot fields change the shot list. On Story and Frames every change saves as you type (FILM_EDITS); the
// Walkthrough holds them until its Save (workspace/walkHold.ts).
export interface ShotEdits {
  change: (s: Shot, change: Partial<Shot>, sequence: boolean) => void; // sequence: length, model or setting
  add: (after: string) => void;
  remove?: (s: Shot) => void; // left out: the card's ✕ deletes from the film
  leave: (then: () => void) => void; // before a click on a picture opens the shot on another page
}

// Edits that save as they're made (Frames, Animate). The Walkthrough passes its own, held until its Save.
export const FILM_EDITS: ShotEdits = {
  change: (s, change) =>
    edit(
      () => {
        Object.assign(shotById(s.id), change);
      },
      { rerender: true },
    ),
  add: after => addFrame(after),
  leave: then => then(),
};

interface FieldProps {
  shot: Shot;
  n: number; // the shot's number in the film, for the field's name
  edits?: ShotEdits;
}

export function TierSelect({ shot: s, n, edits = FILM_EDITS }: FieldProps) {
  return (
    <select
      className="inp"
      value={s.tier}
      onChange={e => edits.change(s, { tier: e.target.value as Tier }, true)}
      aria-label={`Shot ${n} tier`}
    >
      {Object.entries(TIERS).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );
}

export function SecondsField({ shot: s, n, edits = FILM_EDITS }: FieldProps) {
  return (
    <label className="shot-sec">
      <NumberField
        min={String(MIN_SECONDS)}
        max={String(MAX_SECONDS)}
        value={s.dur}
        onCommit={v =>
          edits.change(s, { dur: Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Number(v) || MIN_SECONDS)) }, true)
        }
        aria-label={`Shot ${n} seconds`}
      />
      s
    </label>
  );
}

export function ActionField({ shot: s, n, edits = FILM_EDITS }: FieldProps) {
  return (
    <label className="f">
      What happens
      <textarea
        className="inp shot-action"
        rows={2}
        value={s.action || ""}
        onChange={e => edits.change(s, { action: e.target.value }, false)}
        aria-label={`Shot ${n} action`}
      />
    </label>
  );
}

export function VoField({ shot: s, n, edits = FILM_EDITS }: FieldProps) {
  return (
    <label className="f">
      Voiceover
      <textarea
        className="inp vo"
        rows={1}
        value={s.vo || ""}
        onChange={e => edits.change(s, { vo: e.target.value }, false)}
        placeholder="No voiceover"
        aria-label={`Shot ${n} voiceover`}
      />
    </label>
  );
}
