// Never overwrite what a person changed in the app.
import type { ProviderJson } from "../../lib/types.js";
import {
  FILM_EDITABLE,
  SHOT_EDITABLE,
  designHis,
  planSaid,
  shotRecord,
  sameDesign,
  sameField,
  sameValue,
} from "../../../shared/plan-fields.js";
import { charById, MAIN } from "../../../shared/cast.js";
import { cleanSheetRefs, sheetRefsHis, type SheetSection } from "../../../shared/attach.js";
import type { SheetRef } from "../../../shared/types.js";
import { castPlace, propPlace, settingPlace, type PlanCheck } from "./context.js";

// A sheet's attach list changed on the page stays as it was set (plans.ts); say so when the plan asks for another one.
// A prop sheet's list too, and a location's (same rule - its sheetRefs already existed before a plan could
// set one).
function checkHisSheetRefs({ plan, project, add }: PlanCheck) {
  const snap = project && project.planSnapshot;
  interface Sheet {
    x: ProviderJson;
    live: { sheetRefs?: SheetRef[] } | null | undefined;
    section: SheetSection;
    where: string;
  }
  const sheets: Sheet[] = [
    ...[{ ...plan, id: MAIN }, ...(plan.cast || [])].map((x: ProviderJson): Sheet => ({
      x,
      live: project && charById(project, String(x.id)),
      section: "cast",
      where: x.id === MAIN ? "sheetPrompt" : castPlace(x.id),
    })),
    ...(plan.props || []).map((x: ProviderJson): Sheet => ({
      x,
      live: project && (project.props || []).find(y => y.id === String(x.id)),
      section: "props",
      where: propPlace(x.id),
    })),
    ...(plan.locations || []).map((x: ProviderJson): Sheet => ({
      x,
      live: project && (project.locations || []).find(y => y.id === String(x.id)),
      section: "locations",
      where: settingPlace(x),
    })),
  ];
  for (const { x, live, section, where } of sheets) {
    if (!live || x.sheetRefs === undefined || !sheetRefsHis(snap, String(x.id), live, section)) continue;
    if (sameField(cleanSheetRefs(x.sheetRefs), cleanSheetRefs(live.sheetRefs))) continue;
    add(
      where,
      "warn",
      `The user changed this sheetRefs in Darkroom; their change stays. Put it in the plan: ${JSON.stringify(live.sheetRefs || [])}`,
    );
  }
}

// The film design changed on the Look (avoid list, styles, models) stays as it was set (plans.ts).
function checkHisDesign({ plan, project, add }: PlanCheck) {
  if (!project) return;
  for (const k of FILM_EDITABLE)
    if (plan[k] !== undefined && designHis(project.planSnapshot, project, k) && !sameDesign(plan[k], project[k]))
      add(
        k,
        "warn",
        `The user changed this ${k} in Darkroom; their change stays. Put it in the plan: ${JSON.stringify(project[k] ?? "")}`,
      );
}

// Never overwrite a person's own edits. planSnapshot is what the last plan said (for a shot of theirs no plan has said yet,
// what this plan took from the film: fromFilm); a live field that differs from it was changed by him in the app, and a
// new plan must carry that wording (or he loses it without noticing).
function checkHisShots({ plan, project, add, planShots, shotName }: PlanCheck) {
  if (!project) return;
  for (const s of planShots) {
    const live: ProviderJson = (project.shots || []).find((x: ProviderJson) => String(x.id) === String(s.id)) || null,
      was = shotRecord(project.planSnapshot, plan, s.id);
    if (!live || !was) continue;
    for (const f of SHOT_EDITABLE)
      if (
        s[f] !== undefined &&
        planSaid(was, f) !== undefined &&
        !sameValue(live[f], planSaid(was, f)) &&
        !sameValue(s[f], live[f])
      )
        add(
          shotName(s.id),
          "warn",
          `The user changed this ${f} in Darkroom; their change stays. Put it in the plan: ${JSON.stringify(live[f])}`,
        );
    // A real edit event (live.editedAt, projects.ts markEditedFields), not a diff against the snapshot: a value that
    // only reverted (a stale save, now refused before it gets this far) was never someone typing it, so it never blocks.
    const since = (project.planSnapshot && project.planSnapshot.at) || "";
    for (const f of ["prompt", "motion", "endPrompt"] as const) {
      if (s[f] === undefined) continue;
      const mine = live[f] || "",
        editedAt = live.editedAt && live.editedAt[f];
      if (editedAt && editedAt > since && (s[f] || "") !== mine)
        add(
          shotName(s.id),
          "error",
          `The user edited this ${f} in Darkroom; the plan would overwrite it. Carry their wording into the plan: ${JSON.stringify(mine)}`,
        );
    }
  }
}

function checkHisSettings({ plan, project, add }: PlanCheck) {
  const snap = project && project.planSnapshot;
  if (!snap) return;
  const since = snap.at || "";
  for (const l of plan.locations || []) {
    const live = (project.locations || []).find((x: ProviderJson) => x.id === l.id),
      editedAt = live && live.editedAt && live.editedAt.prompt;
    // A real edit event (live.editedAt, projects.ts markEditedFields), not a diff against the snapshot.
    if (live && editedAt && editedAt > since && l.prompt !== undefined && l.prompt !== (live.prompt || ""))
      add(
        settingPlace(l),
        "error",
        `The user edited this prompt in Darkroom; the plan would overwrite it. Carry their wording into the plan: ${JSON.stringify(live.prompt)}`,
      );
  }
}

export function checkHisEdits(ctx: PlanCheck) {
  checkHisSheetRefs(ctx);
  checkHisDesign(ctx);
  checkHisShots(ctx);
  checkHisSettings(ctx);
}
