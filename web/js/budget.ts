// The film's money at a glance: what's spent, roughly what's still to spend to finish, and the cap.
import { state } from "./store.js";
import type { Film } from "../../shared/types.js";

export interface Budget {
  spent: number;
  ahead: number; // rough cost still to come: empty frames plus clips not made yet
  cap: number;
  over: boolean; // spent plus what's ahead would pass the cap
}

export function aheadOf(p: Film): number {
  const r = state.health?.rates.image || 0.034;
  const pictures =
    p.shots.filter(s => s.frame.status === "empty").length + p.locations.filter(l => l.still.status === "empty").length;
  const clips = p.shots
    .filter(s => s.tier !== "still" && !s.clip.file)
    .reduce((a, s) => a + (p.meta?.clipPlans?.[s.id]?.cost || 0), 0); // a shot just added has no price until the server answers
  return pictures * r + clips;
}

export function budgetOf(p: Film, cap = p.budget): Budget {
  const ahead = aheadOf(p);
  return { spent: p.spent, ahead, cap, over: p.spent + ahead > cap };
}

// Share of the cap, 0 to 100, for a meter.
export const pctOf = (n: number, cap: number): number => (cap > 0 ? Math.min(100, (n / cap) * 100) : 100);
