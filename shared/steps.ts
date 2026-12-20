// The Create steps, in order. Links and buttons go to a step by its key, never by its position, so adding or
// removing a step can't send a button to the wrong page. p.ui.step / p.ui.max store positions in this list.
import type { Ui } from "./types.js";

export const STEPS: [string, string][] = [
  ["story", "Story"],
  ["characters", "Characters"],
  ["locations", "Locations"],
  ["style", "Style Frame"],
  ["frames", "Frames"],
  ["animate", "Animate"],
  ["edit", "Edit"],
  ["post", "Post"],
];
export const STEP_KEYS = STEPS.map(s => s[0]);
export const STEP_NAMES = STEPS.map(s => s[1]);
// A key ("frames") or a position ("3") to a position.
export const stepIndex = (k: string | number): number => {
  const i = STEP_KEYS.indexOf(String(k));
  return i >= 0 ? i : Math.max(0, Math.min(STEPS.length - 1, Number(k) || 0));
};
export const stepKey = (i?: number): string => STEP_KEYS[Math.max(0, Math.min(STEPS.length - 1, i || 0))];

// Version 2: Settings and Key frames became one step ("frames"), so every step after them moved up one.
// Version 3: Edit was added between Export and Post, so Post moved down one.
// Version 4: Look was added before Character, so every step from Character on moved down one.
// Version 5: Look and Character became one step, so every step after Character moved up one.
// Version 6: Edit was removed, so Post moved up one and a film left on Edit lands on Export.
// Version 7 (UI restructure): Idea and Walkthrough became Story, Look & characters became Characters, and
// Settings & frames split into Locations then Frames. Same count, so only the first four positions move.
// Also in version 7: Export became Edit (Darkroom's own editor, with the CapCut folder inside it). Same place, so nothing moves.
// Version 8: Style Frame was added before Characters, so every step from Characters on moved down one.
// Version 9: Style Frame moved from before Characters to after Locations (position 4), so it can attach
// real character sheets and location stills as references instead of describing them in words - Characters and
// Locations each move up one, and Style Frame itself moves from 1 to 3.
export const STEPS_VERSION = 9;
const V6_TO_V7 = [0, 0, 1, 3, 4, 5, 6];
// v8 order: 0 Story, 1 Style, 2 Characters, 3 Locations, 4 Frames... -> v9: 0 Story, 1 Characters, 2 Locations, 3 Style, 4 Frames...
const V8_TO_V9 = [0, 3, 1, 2, 4, 5, 6, 7];
export function migrateUi(ui: Ui): Ui {
  if (ui.stepsV === STEPS_VERSION) return ui;
  let step = ui.step || 0,
    max = ui.max || 0;
  if ((ui.stepsV || 1) < 2) {
    const shift = (n: number) => (n >= 4 ? n - 1 : n);
    step = shift(step);
    max = shift(max);
  } // old: 3 Settings, 4 Key frames, 5 Animate, 6 Export, 7 Post
  if ((ui.stepsV || 1) < 3) {
    const shift = (n: number) => (n >= 6 ? n + 1 : n);
    step = shift(step);
    max = shift(max);
  } // v2: 5 Export, 6 Post
  if ((ui.stepsV || 1) < 4) {
    const shift = (n: number) => (n >= 2 ? n + 1 : n);
    step = shift(step);
    max = shift(max);
  } // v3: 2 Character
  if ((ui.stepsV || 1) < 5) {
    const shift = (n: number) => (n >= 3 ? n - 1 : n);
    step = shift(step);
    max = shift(max);
  } // v4: 2 Look, 3 Character
  if ((ui.stepsV || 1) < 6) {
    const shift = (n: number) => (n >= 6 ? n - 1 : n);
    step = shift(step);
    max = shift(max);
  } // v5: 6 Edit, 7 Post
  if ((ui.stepsV || 1) < 7) {
    const shift = (n: number) => V6_TO_V7[Math.max(0, Math.min(6, n))];
    step = shift(step);
    max = shift(max);
  } // v6: 0 Idea, 1 Walkthrough, 2 Look & characters, 3 Settings & frames
  if ((ui.stepsV || 1) < 8) {
    const shift = (n: number) => (n >= 1 ? n + 1 : n);
    step = shift(step);
    max = shift(max);
  } // v7: 1 Characters
  if ((ui.stepsV || 1) < 9) {
    const shift = (n: number) => V8_TO_V9[Math.max(0, Math.min(7, n))];
    step = shift(step);
    max = shift(max);
  } // v8: 0 Story, 1 Style, 2 Characters, 3 Locations
  return { ...ui, step, max, stepsV: STEPS_VERSION };
}
