// What the Post step's pieces share: the film's captions, and the post for the video on the page.
import { P, edit } from "../../store.js";
import { NAMES } from "../../tabs/shared.js";
import type { Captions, Film, Post } from "../../../../shared/types.js";

export { NAMES };
export const PLATFORMS = Object.keys(NAMES);
export const WORD: Record<string, string> = {
  working: "Posting…",
  done: "Posted",
  failed: "Failed",
  scheduled: "Scheduled",
};
const CHIP: Record<string, string> = { done: "ok", failed: "bad", scheduled: "review" };
export const chipFor = (state?: string) => CHIP[state || ""] || "busy";

export const caps = (): Captions => P().captions || {};
export const chosen = (c: Captions = caps()) => PLATFORMS.filter(k => (c.platforms || PLATFORMS).includes(k));
export const whenOf = (c: Captions) => (c.when === "schedule" ? "schedule" : "now");

export const setCaptions = (change: Partial<Captions>) =>
  edit(
    p => {
      p.captions = { ...p.captions, ...change };
    },
    { rerender: true },
  );

// The post for the video on this page: shown while it goes out and once it's up (with links).
// Earlier posts stay in the project's data, for the analytics page, but aren't listed here.
export const currentOf = (p: Film): Post | null =>
  (p.posts || [])
    .slice()
    .reverse()
    .find(y => p.final && y.file === p.final.file) || null;

// Why the Post button can't be clicked yet, or "".
export function whyNotPost(p: Film, c: Captions, setUp: boolean, now = new Date()) {
  const on = chosen(c),
    when = whenOf(c),
    posting = (p.posts || []).some(x => x.status === "posting" && !x.scheduleAt);
  const sent =
    p.final &&
    (p.posts || []).some(
      x => x.file === p.final?.file && ["posting", "scheduled", "done", "partial"].includes(x.status),
    );
  if (!p.final) return "Add the final video first.";
  if (!on.length) return "Pick at least one platform.";
  if (on.includes("youtube") && !(c.youtubeTitle || "").trim()) return "YouTube needs a title.";
  if (when === "schedule" && !c.scheduleLocal) return "Pick a time to post.";
  if (when === "schedule" && !(new Date(String(c.scheduleLocal)) > now)) return "Pick a time in the future.";
  if (posting) return "A post is still going out.";
  if (sent) return "This video is already posted. Use a new video to post again.";
  if (!setUp) return "Finish the one-time setup above.";
  return "";
}
