// Story: Darkroom Studio's first page, one box that takes the story. The shot list Claude writes from it is seen
// and edited in the Walkthrough; Story counts as done once that shot list exists, not as soon as there's any text.
import type { Film } from "../../../shared/types.js";
import * as idea from "./idea.js";

export const key = "story";
export const title = "Story";
export const done = (p: Film) => p.shots.length > 0;

export function Page() {
  return <idea.Page />;
}
