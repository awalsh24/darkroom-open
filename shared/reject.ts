// Why a Reject dialog exists at all: the click-only reasons below used to be the whole
// feature, people skipped them because they rarely fit, and only 6 rejections in the whole database ever got a
// reason. A rejection now always carries a typed reason; these are just words a quick tag can drop into that box,
// never a saved value by themselves. Generic on purpose: no look, story or film is named here.
export const REJECT_TAGS: string[] = [
  "face/identity",
  "hands",
  "wrong camera",
  "wrong place/layout",
  "style off",
  "motion/physics",
  "morph",
];
