// Checks that a plan fits the film as it stands: what was deleted, added or reordered, and what each setting needs.
import type { ProviderJson } from "../../lib/types.js";
import { lower } from "./rules.js";
import { castOf, MAIN, usedCharIds } from "../../../shared/cast.js";
import { filmPictures, sheetRefParts } from "../../../shared/attach.js";
import {
  castPlace,
  propPlace,
  removedSettingPlace,
  settingPlace,
  shotName as nameAmong,
  type PlanCheck,
} from "./context.js";

// The MCP draft follows what was deleted, added and reordered in Darkroom before every check (mcp/draft.ts), so these
// two only speak when a plan reaches the check without that: they say what Load will do, once per check.
export function checkDeleted({ plan, project, add, shotName }: PlanCheck) {
  // Deleted in Darkroom (the ✕ on a card): they stay deleted whatever the plan says.
  const del = (project && project.removed) || {};
  for (const l of plan.locations || [])
    if ((del.locations || []).includes(l.id))
      add(
        settingPlace(l),
        "warn",
        "The user deleted this setting in Darkroom; it stays deleted. Remove it from the plan (and any shot that uses it)",
      );
  for (const s of plan.shots || [])
    if ((del.shots || []).map(String).includes(String(s.id)))
      add(shotName(s.id), "warn", "The user deleted this frame in Darkroom; it stays deleted. Remove it from the plan");
}

export function checkOrder({ plan, project, add }: PlanCheck) {
  // Frames added or reordered in Darkroom: Load keeps that order and those frames. A setting that's added needs nothing:
  // Load leaves it alone, and get_film shows it.
  const liveShots = (project && project.shots) || [],
    liveOrder = liveShots.map(s => String(s.id)),
    snapOrder = project && project.planSnapshot && project.planSnapshot.order;
  const planOrder = (plan.shots || []).map((s: ProviderJson) => String(s.id)),
    inPlan = liveOrder.filter(id => planOrder.includes(id));
  if (
    snapOrder &&
    liveOrder.join() !== snapOrder.join() &&
    inPlan.join() !== planOrder.filter((id: string) => liveOrder.includes(id)).join()
  )
    add(
      "plan.shots",
      "warn",
      `The user reordered or added frames in Darkroom; Load keeps their order: ${liveShots.map((s, k) => `${k + 1} "${s.label || s.id}" (id ${s.id})`).join(", ")}. Put the plan's shots in that order`,
    );
  for (const s of liveShots)
    if (
      snapOrder &&
      !snapOrder.includes(String(s.id)) &&
      !(plan.shots || []).some((x: ProviderJson) => String(x.id) === String(s.id))
    )
      add(
        nameAmong(liveShots, s.id),
        "warn",
        `The user added this frame in Darkroom (id ${s.id}, setting "${s.loc || ""}"; numbered by its place on their timeline, not in the plan); Load keeps it. Add it to the plan`,
      );
}

export function checkSets({ plan, project, add }: PlanCheck) {
  // Camera plates belong to a main setting (set: "<id>"), drawn from words for one shot's camera.
  const allLocs = new Set([
    ...(plan.locations || []).map((l: ProviderJson) => l.id),
    ...((project && project.locations) || []).map(l => l.id),
  ]);
  const chars = new Set([
    MAIN,
    ...(plan.cast || []).map((c: ProviderJson) => String(c.id)),
    ...((project && project.cast) || []).map(c => String(c.id)),
  ]);
  const pictures = project ? filmPictures(project) : new Set<string>(),
    attached = new Set(
      [
        ...(project ? castOf(project) : []),
        ...((project && project.props) || []),
        ...((project && project.locations) || []),
      ].flatMap(c => (c.sheetRefs || []).map(r => sheetRefParts(r).id)),
    );
  // Character sheets, prop sheets and location sheets attach the same way.
  const sheets: [ProviderJson, string][] = [
    [plan, "sheetPrompt"],
    ...(plan.cast || []).map((c: ProviderJson): [ProviderJson, string] => [c, castPlace(c.id)]),
    ...(plan.props || []).map((x: ProviderJson): [ProviderJson, string] => [x, propPlace(x.id)]),
    ...(plan.locations || []).map((l: ProviderJson): [ProviderJson, string] => [l, settingPlace(l)]),
  ];
  for (const [c, where] of sheets)
    for (const ref of c.sheetRefs || []) {
      const id = String(typeof ref === "string" ? ref : ref?.id);
      // "file:<picture>": a picture the film already has (a frame, a prop sheet, an upload attached on the page).
      const known = id.startsWith("sheet:")
        ? chars.has(id.slice("sheet:".length))
        : id.startsWith("file:")
          ? !!project && (pictures.has(id.slice("file:".length)) || attached.has(id))
          : allLocs.has(id);
      if (!known) add(where, "error", `sheetRefs "${id}" isn't a picture in this film`);
    }
  // A character a shot still shows can't be removed (removeCast).
  const shown = new Set(
    (plan.shots || []).flatMap((s: ProviderJson) => [...(s.chars || []), ...(s.endChars || [])].map(String)),
  );
  for (const id of plan.removeCast || [])
    if (shown.has(String(id)))
      add(
        castPlace(id),
        "error",
        `removeCast "${id}": a shot still shows this character; take them off the shot first`,
      );
  for (const l of plan.locations || [])
    if (l.set && !allLocs.has(l.set))
      add(settingPlace(l), "error", `camera plate for "${l.set}", which isn't a setting`);
}

export function checkRemovedSettings({ plan, add, shotName }: PlanCheck) {
  // Removing a setting a shot (or a camera plate) still uses would leave the shot without its picture.
  for (const id of plan.removeLocations || []) {
    const users = (plan.shots || []).filter((s: ProviderJson) => s.loc === id).map((s: ProviderJson) => shotName(s.id));
    const plates = (plan.locations || []).filter((l: ProviderJson) => l.set === id).map((l: ProviderJson) => l.id);
    if (users.length || plates.length)
      add(
        removedSettingPlace(id),
        "error",
        `still used by ${[...users, ...plates.map((x: ProviderJson) => `plate "${x}"`)].join(", ")}`,
      );
    if ((plan.locations || []).some((l: ProviderJson) => l.id === id))
      add(removedSettingPlace(id), "error", "is also listed in plan.locations");
  }
}

// Playbook 12 / 6.2: cameras were defaulting to eye level and locked off almost everywhere instead of being chosen
// per shot (one real film: 68 of 99 shots level, 83 of 99 locked off). A warning, never an error: taste is
// a person's call, and a film that genuinely wants that look can still have it.
const EYE_LEVEL_WORDING = /\blevel\b(?!\s+with)/;
const LOCKED_OFF_WORDING = /\blocked[ -]off\b/;
export function checkCameraVariety({ plan, add, shotName }: PlanCheck) {
  const moving = (plan.shots || []).filter((s: ProviderJson) => s.tier !== "still");
  if (!moving.length) return;
  const flat = moving.filter(
    (s: ProviderJson) => EYE_LEVEL_WORDING.test(lower(s.prompt)) && LOCKED_OFF_WORDING.test(lower(s.motion)),
  );
  if (flat.length > moving.length / 3)
    add(
      "plan.shots",
      "warn",
      `${flat.length} of ${moving.length} shots are eye-level and locked off, more than a third: ${flat
        .map((s: ProviderJson) => shotName(s.id))
        .join(", ")}. Choose each shot's camera for what it needs (playbook 12), not a default`,
    );
}

// Once Film.styleRef is set (the style frame, or "Use as style reference" on any approved picture) every other
// prompt's style text shrinks to styleLimits alone (styleLine, prompts/compose.ts) - an empty styleLimits then
// sends no style text at all, not even the full style bible as a fallback.
export function checkStyleLimits({ plan, project, add }: PlanCheck) {
  if (project?.styleRef && !String(plan.styleLimits ?? project.styleLimits ?? "").trim())
    add(
      "styleLimits",
      "warn",
      "a style reference is set (p.styleRef) but styleLimits is empty: every other prompt's style text would carry nothing at all, not even the full style bible as a fallback",
    );
}

export function checkPainterly({ plan, add }: PlanCheck) {
  // Painterly wording without "full-bleed" drew a paper border (a real film).
  if (
    /watercolou?r|gouache|painted|painterly/.test(lower(plan.style)) &&
    !/full-bleed|edge to edge/.test(lower(plan.style))
  )
    add("style bible", "error", 'painterly style without "full-bleed, edge to edge, no paper border"');
}

export function checkPicturesSeen({ plan, project, add, liveChar }: PlanCheck) {
  // Prompts that build on a picture must have been checked against THAT picture (a real case: the bed on the wrong side,
  // the wrong t-shirt). plan.seen lists every picture Claude opened and checked the prompts against; a re-uploaded or
  // regenerated picture has a new file name, so it has to be looked at again.
  if (project) {
    const seen = new Set(Object.keys(plan.seen || {}));
    const need = new Map();
    // Only prompts actually written need their pictures checked; pending ones are written after a look.
    const written = (plan.shots || []).filter((s: ProviderJson) => String(s.prompt || "").trim());
    // Every sheet of a character a written prompt (or its last frame) shows.
    for (const id of usedCharIds(written)) {
      const c = liveChar(id);
      if (c && c.sheet) need.set(c.sheet, id === MAIN ? "the character sheet" : `${c.name || id}'s character sheet`);
    }
    for (const s of written) {
      const l = (project.locations || []).find((x: ProviderJson) => x.id === s.loc);
      if (l && l.still && l.still.file) need.set(l.still.file, `the "${l.name}" setting picture`);
    }
    for (const [file, what] of need)
      if (!seen.has(file))
        add(
          "plan.seen",
          "error",
          `${what} (${file}) hasn't been looked at: open it, check every prompt that uses it, then add it to plan["seen"] with a note of what's where`,
        );
  }
}
