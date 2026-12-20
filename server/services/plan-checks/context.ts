// What every plan check shares: the plan, the live film, and the facts worked out once from both.
import type { ProviderJson } from "../../lib/types.js";
import type { Film, PlanJson } from "../../../shared/types.js";
import { MAIN } from "../../../shared/cast.js";
import { designHis } from "../../../shared/plan-fields.js";

export interface Issue {
  where: string;
  level: string;
  msg: string;
}

// How a person names a shot: shot 8 "He kneels", its place in the plan and its label. The plan check and the MCP both use
// this, so Claude never has to translate an id into the number a person says.
export function shotName(shots: readonly { id: unknown; label?: string }[], id: unknown): string {
  const k = shots.findIndex(x => String(x.id) === String(id));
  return k < 0 ? `shot ${id}` : `shot ${k + 1} "${shots[k].label || id}"`;
}

// Where the plan check puts its other issues, in the same words everywhere: every check uses these, and so does the MCP
// (mcp/draft.ts) to pick out the issues about the item a change touched.
export const settingPlace = (l: { id: unknown; name?: string }): string => `setting "${l.name || l.id}"`;
export const castPlace = (id: unknown): string => `cast "${id}"`;
export const propPlace = (id: unknown): string => `prop "${id}"`;
export const removedSettingPlace = (id: unknown): string => `removeLocations "${id}"`;

export function planCheck(
  plan: PlanJson,
  project: Film | null,
  add: (where: string, level: string, msg: string) => void,
) {
  const shots = project?.shots || [],
    locations = project?.locations || [];
  const approved = new Map(
    shots.filter(s => s.frame && s.frame.status === "approved").map(s => [String(s.id), s.frame.promptUsed]),
  );
  const approvedEnds = new Map(
    shots.filter(s => s.end && s.end.status === "approved").map(s => [String(s.id), s.end.promptUsed]),
  );
  // Each shot's approved middle frames, by index, for the same "approved stays provable" guard as frame/end.
  const approvedMids = new Map<string, Map<number, string>>(
    shots
      .filter(s => (s.mid || []).some((f: ProviderJson) => f && f.status === "approved"))
      .map(s => [
        String(s.id),
        new Map(
          (s.mid || [])
            .map((f: ProviderJson, i: number) => [i, f] as [number, ProviderJson])
            .filter(([, f]) => f.status === "approved")
            .map(([i, f]) => [i, f.promptUsed]),
        ),
      ]),
  );
  const approvedLocs = new Map(
    locations.filter(l => l.still && l.still.status === "approved").map(l => [l.id, l.still.promptUsed]),
  );
  // The look comes first: settings and sheets wait until the film's look cards are approved, so nothing is made ahead of it.
  // The plan's word wins, so a plan can promote an approved look card into a real setting.
  const planLocIds = new Set((plan.locations || []).map((l: ProviderJson) => l.id));
  const cardIds = new Set<string>(
    [...(plan.locations || []), ...locations.filter(l => !planLocIds.has(l.id))].filter(l => l.anchor).map(l => l.id),
  );
  const locOk = (id: string) => {
    const l = locations.find(y => y.id === id);
    return !!(l && l.still && l.still.status === "approved");
  };
  // Style frames (December v2, playbook 4.6/12): reference pictures the film's rendering is checked against. The
  // plan's word wins (as cardIds/the look does), so a plan can add or promote any number of them.
  const styleFrameIds = new Set<string>(
    [...(plan.locations || []), ...locations.filter(l => !planLocIds.has(l.id))]
      .filter((l: ProviderJson) => l.styleFrame)
      .map((l: ProviderJson) => l.id),
  );
  // No live project: nothing can be "approved" yet to check against (the same convention lookWaiting uses above),
  // so this never blocks a plan-only check that isn't exercising approval staging at all. A film can also get here
  // without ever flagging a location styleFrame at all: "Use as style reference" (Animate) on any approved picture
  // sets Film.styleRef directly, which some existing films use instead of building a dedicated one.
  const styleFrameReady = !project || !!project.styleRef || [...styleFrameIds].some(id => locOk(id));
  const planShots = (plan.shots || []) as ProviderJson[];
  // Every setting the plan or the film has (the plan's wins), for which angles belong to one set.
  const setList = [...(plan.locations || []), ...locations.filter(l => !planLocIds.has(l.id))] as {
    id: string;
    name?: string;
    set?: string | null;
  }[];
  const planCast = new Map<string, ProviderJson>((plan.cast || []).map((c: ProviderJson) => [c.id, c]));
  return {
    plan,
    project,
    add,
    approved,
    approvedEnds,
    approvedMids,
    approvedLocs,
    cardIds,
    lookWaiting: !!project && [...cardIds].some(id => !locOk(id)),
    styleFrameIds,
    styleFrameReady,
    locOk,
    // A film with approved clips is proven by those clips, so its older, longer text isn't held to these limits.
    clipDone: (id: string) => shots.some(s => String(s.id) === String(id) && s.clip && s.clip.status === "approved"),
    frameOk: (id: string) => {
      const x = shots.find(y => String(y.id) === String(id));
      return !!(x && x.frame && x.frame.status === "approved");
    },
    endOk: (id: string) => approvedEnds.has(String(id)),
    setList,
    // How a person sees things: shot 8 "He kneels" (its place on the timeline), a setting's name, a character's name.
    shotName: (id: string | number) => shotName(planShots, id),
    setName: (id?: string | null) => setList.find(l => l.id === id)?.name || id || "this setting",
    charName: (id: string) =>
      id === MAIN
        ? plan.characterName || project?.character?.name || "the lead"
        : planCast.get(id)?.name || (project?.cast || []).find(c => c.id === id)?.name || id,
    // What Load will leave the film with: a design changed on the Look stays as it was set (plans.ts).
    routes:
      (project && designHis(project.planSnapshot, project, "models") ? project.models : plan.models) ||
      project?.models ||
      {},
    styles: ((project && designHis(project.planSnapshot, project, "styles") ? project.styles : plan.styles) ||
      project?.styles ||
      {}) as Record<string, ProviderJson>,
    planCast,
    liveChar: (id: string) => (id === MAIN ? project?.character : (project?.cast || []).find(c => c.id === id)),
    planShots,
  };
}

export type PlanCheck = ReturnType<typeof planCheck>;
