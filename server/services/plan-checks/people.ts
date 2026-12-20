// Checks on the characters: every one the shots show has a sheet prompt and, until drawn, a written design.
import { DESIGN_ITEMS, EXTRA_DESIGN, lower } from "./rules.js";
import { MAIN, usedCharIds } from "../../../shared/cast.js";
import { castPlace, type PlanCheck } from "./context.js";

// Gemini knows only the words and the attached pictures: a sheet prompt that names another character
// ("built exactly like another character") has to attach that character's sheet, or someone has to find it and attach it by hand.
export function checkSheetNames({ plan, add }: PlanCheck) {
  const people = [
    { id: MAIN, name: String(plan.characterName || "") },
    ...(plan.cast || []).map((c: { id: string; name?: string }) => ({ id: String(c.id), name: String(c.name || "") })),
  ].map(x => ({ ...x, word: x.name.replace(/^the\s+/i, "").trim() }));
  const attaches = (c: { sheetRefs?: unknown[] }, id: string) =>
    (c.sheetRefs || []).some(r => (typeof r === "string" ? r : (r as { id?: string })?.id) === `sheet:${id}`);
  for (const c of [{ ...plan, id: MAIN }, ...(plan.cast || [])]) {
    const text = String(c.sheetPrompt || "");
    if (!text.trim()) continue;
    for (const other of people)
      if (
        other.id !== String(c.id) &&
        other.word.length > 2 &&
        new RegExp(`\\b${other.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text) &&
        !attaches(c, other.id)
      )
        add(
          c.id === MAIN ? "sheetPrompt" : castPlace(c.id),
          "error",
          `the sheet prompt names ${other.name}, but ${other.name}'s sheet isn't attached. Gemini knows only the words and the attached pictures: add "sheet:${other.id}" to sheetRefs, or describe them in full`,
        );
  }
}

export function checkSheets({ plan, add, planCast, liveChar, lookWaiting, styleFrameReady }: PlanCheck) {
  // Each character needs a sheet prompt saying who they are. The shared layout (prompts/image/sheet.md) carries every angle;
  // one that brings its own layout has to carry them itself. It's made in Gemini.
  // Each character the shots show needs one (shot.chars / endChars; the lead when unset), until its sheet is uploaded.
  for (const id of usedCharIds(plan.shots)) {
    const where = id === MAIN ? "sheetPrompt" : castPlace(id);
    if (id !== MAIN && !planCast.has(id) && !liveChar(id)) {
      add(where, "error", `shots show "${id}", who isn't in plan.cast`);
      continue;
    }
    if (liveChar(id)?.sheet) continue;
    const sp = lower(id === MAIN ? plan.sheetPrompt : planCast.get(id)?.sheetPrompt);
    // Sheet prompts may be asked for before the look is approved: allowed, with a reminder to reread them.
    if (sp.trim() && lookWaiting)
      add(
        where,
        "warn",
        "sheet prompt written before the look is approved: reread it once the look pictures are approved",
      );
    // The style frame (December, playbook 4.6/12) carries the look once approved: a sheet written ahead of it can
    // still be made - unlike the look above, this never pends it - but reread it once the style frame lands.
    if (sp.trim() && !styleFrameReady)
      add(where, "warn", "sheet prompt written before a style frame is approved: reread it once one is approved");
    // While the look waits for approval the sheet prompt can't be written yet (section 3, stage 1), so it's pending, like
    // a frame prompt waiting on its setting.
    if (!sp.trim() && lookWaiting) add(where, "warn", "sheet prompt pending (written once the look is approved)");
    else if (!sp.trim())
      add(
        where,
        "error",
        `no sheetPrompt${id === MAIN ? "" : ` for "${id}"`}: say who the character is, for the sheet the user makes in Gemini`,
      );
    else if ((id === MAIN ? plan : planCast.get(id) || {}).sheetLayout === "own")
      for (const [k, re] of <[string, RegExp][]>[
        ["front", /\bfront\b/],
        ["profile/side", /\b(profile|side)\b/],
        ["back", /\bback\b/],
        ["face close-up", /close-?up/],
      ])
        if (!re.test(sp))
          add(where, "error", `character sheet prompt${id === MAIN ? "" : ` for "${id}"`} has no ${k} view`);
  }
}

export function checkDesigns({ plan, add, planCast, liveChar }: PlanCheck) {
  // Every character still to be drawn gets a short written design first. This only catches what's missing: whether it's
  // any good is a person's call when they read it in Darkroom. A sheet already uploaded has passed that point.
  const drawing = usedCharIds(plan.shots).filter(id => !liveChar(id)?.sheet),
    keys = new Map(),
    colors = new Map();
  const planChar = (id: string) => (id === MAIN ? plan : planCast.get(id) || {});
  for (const id of usedCharIds(plan.shots)) {
    const k = (planChar(id).matte || {}).key;
    if (k) keys.set(lower(k), id);
  }
  for (const id of drawing) {
    const where = id === MAIN ? "design" : castPlace(id),
      c = planChar(id),
      d = c.design;
    if (id !== MAIN && !planCast.has(id)) continue;
    if (!d) {
      add(
        where,
        "error",
        `no design${id === MAIN ? "" : ` for "${id}"`}: write its silhouette, signature color, asymmetry, costume mark, contrast and prop before its sheet`,
      );
      continue;
    }
    for (const k of d.role === "extra" ? EXTRA_DESIGN : DESIGN_ITEMS)
      if (!String(d[k] || "").trim())
        add(where, "error", `design has no ${k}: say what it is, or write "none" and why`);
    const color = lower(d.color);
    if (color.trim()) {
      if (!/^#[0-9a-f]{6}$/.test(color)) add(where, "error", `design color "${d.color}" isn't a #rrggbb color`);
      if (colors.has(color)) add(where, "error", `design color ${d.color} already belongs to "${colors.get(color)}"`);
      else colors.set(color, id);
      if (keys.has(color))
        add(
          where,
          "error",
          `design color ${d.color} is the matte key of "${keys.get(color)}", so it would be swapped out`,
        );
    }
    // Advice only: a character with no face has no expressions.
    const sp = lower(c.sheetPrompt);
    if (!sp.trim()) continue;
    const missing = [];
    if (color.trim() && !sp.includes(color)) missing.push(`its color ${d.color}`);
    if (c.sheetLayout === "own" && d.role !== "extra" && !/expressions?/.test(sp)) missing.push("expressions");
    if (missing.length) add(where, "warn", `sheet prompt doesn't mention ${missing.join(", ")}`);
  }
}
