// Step 5: turn key frames into clips. Laid out like an editor: a shot list on the left, one inspector on the right.
// Every setting is a choice you can switch back (nothing is deleted), and setting changes offer Undo.
import type { ReactNode } from "react";
import { stepIndex } from "/shared/steps.js";
import {
  cameraOnly,
  cameraTravels,
  needsDestination,
  dialogueAddition,
  hasAction,
  hasEndFrame,
  hasMidFrames,
  modeOf,
  modelKey,
  billFor,
  motionChanged,
  midKindAt,
  resolveClipRef,
} from "/shared/clips.js";
import { clipRefChoices } from "/shared/attach.js";
import { motionLine, finalFile, matteWarning, earlierVersions, refOf } from "/shared/frames.js";
import { money, readFile, toast } from "../util.js";
import { act, assetUrl, edit, nextShot, P, projectPost, render, shotById, state, undoable } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { Confirm, FileInput, Panel, Spin } from "../react/fields.js";
import { go, selectShot } from "../navigate.js";
import { imageRate } from "../components/picture.js";
import { cropClip, cropFrame, endFrameAct, moveFrame, runBatch, setStyleRef } from "../components/frameActions.js";
import { ActItOut, ReferenceBlock, ReferenceModelNote } from "../components/motionReference.js";
import type { Film, ItemId, Shot, Take, Tier } from "../../../shared/types.js";
import { Thumbnail, StatusDot } from "../ui/Media.js";
import { ApproveButton } from "../components/ApproveButton.js";
import { RejectBar } from "../components/RejectBar.js";
import { rejectWithReason } from "../ui/RejectDialog.js";
import { VersionStage } from "../components/studio/VersionStage.js";
import { Workspace } from "../workspace/Workspace.js";
import { currentShot, openPanel } from "../workspace/actions.js";
import { batchText, clipWorking, pictureStatus } from "../workspace/status.js";
import type { PanelTarget } from "../store.js";
import { openFilmSettings } from "../components/filmSettings/FilmSettings.js";
import { PickerPanel, type Group } from "../components/Picker.js";

export const title = "Animate";
export const key = "animate";
export const done = (p: Film) => p.shots.length > 0 && p.shots.every(s => s.clip.status === "approved");

type Mode = "still" | "animate" | "end";
interface Job {
  shotId: string;
  status: string;
  message: string;
}
const MODE_NAMES: Record<Mode, string> = { still: "Still", animate: "Animate", end: "Animate to a last frame" };

const jobs = () => state.jobs as Job[];
const BATCH = "clips"; // the "Generate N remaining clips" run
const job = (s: Shot) => jobs().find(j => String(j.shotId) === String(s.id) && j.status === "running");
// A clip that lands on its own last frame waits until that picture exists and is approved.
const endMissing = (s: Shot) => s.endFrame === "own" && !(s.end.file && s.end.status === "approved");
const ready = (s: Shot) =>
  modeOf(s) !== "still" &&
  !!s.frame.file &&
  s.frame.status === "approved" &&
  !!(s.motion || "").trim() &&
  !s.clip.file &&
  !job(s) &&
  !endMissing(s);
const lastTake = (s: Shot): Take | undefined =>
  s.clip.takes.find(t => t.file === s.clip.file) || s.clip.takes[s.clip.takes.length - 1];
const no = (s: Shot) => P().shots.indexOf(s) + 1;

// Price of this shot under a given mode and quality, before you switch to it.
const QUALITY_TIERS = new Set<Tier>(["hero", "acting", "camera", "move", "reveal"]);
const qualityOf = (s: Shot) => (QUALITY_TIERS.has(s.tier) ? s.tier : "standard");
const modelInfo = (s: Shot) => state.health?.clipModels[modelKey(s, P().models) || ""];
function priceFor(s: Shot, mode: Mode, quality: string = qualityOf(s)) {
  const models = state.health?.clipModels;
  if (mode === "still" || !models) return { cost: 0, label: "", billed: 0 };
  // mid carries over from the real shot: a middle-frame shot always resolves to the acting route's model
  // (shared/clips.ts modelKey), whatever tier is being previewed here, so the switcher's price/label is never
  // wrong for an option that hasn't been picked yet.
  const k =
    modelKey(
      { tier: quality as Tier, endFrame: mode === "end" ? "own" : "none", mid: s.mid, clipSheet: s.clipSheet } as Shot,
      P().models,
    ) || "";
  const label = models[k].label as string;
  return {
    ...billFor(models[k], s.dur, s.res),
    label: hasMidFrames(s) ? `${label} (middle frame)` : s.clipSheet ? `${label} (+ sheet)` : label,
  };
}

function selected() {
  const p = P(),
    id = state.shot;
  return (
    p.shots.find(s => String(s.id) === String(id)) || p.shots.find(s => s.clip.status !== "approved") || p.shots[0]
  );
}
const select = (id: ItemId) => selectShot(id);

function status(s: Shot): [string, string] {
  if (modeOf(s) === "still")
    return s.clip.status === "approved" ? ["ok", "✓ Approved"] : ["review", "Still: approve it"];
  if (job(s)) return ["busy", "Making…"];
  if (s.clip.status === "approved") return ["ok", "✓ Approved"];
  if (s.clip.file) return ["review", "To review"];
  if (!s.frame.file || s.frame.status !== "approved") return ["muted", "Needs key frame"];
  if (endMissing(s)) return ["muted", s.end.file ? "Approve last frame" : "Needs last frame"];
  return ["ready", "Not made yet"];
}

// ---------- actions ----------
// The shot shows as working from the click on: busy while the server starts the job, then the job itself.
function makeClip(id: ItemId) {
  return act(`clip:${id}`, async () => {
    const r = await projectPost(`/clips/${id}/generate`);
    state.jobs = [...jobs(), { shotId: String(id), status: "running", message: "Starting" }];
    return r;
  });
}

// optimistic: how this action changes the clip, shown at once rather than waiting on the round trip (approve,
// reject and the like are known outcomes; the server's own answer lands on top once it's back).
const clipAct = (id: ItemId, action: string, file?: string, optimistic?: (s: Shot) => void) =>
  act(`clip:${id}`, () => projectPost(`/clips/${id}/action`, { action, file }), {
    optimistic: optimistic && (() => optimistic(shotById(id))),
  });
export async function uploadEnd(id: ItemId, file?: File) {
  if (!file || !file.type.startsWith("image/")) return toast("That file isn't an image.");
  const image = await readFile(file);
  return act(`end:${id}`, () => projectPost(`/clips/${id}/end-frame`, { action: "upload", image }));
}

function setMode(id: ItemId, m: Mode) {
  const s = shotById(id);
  if (modeOf(s) === m) return;
  undoable(`Shot ${no(s)}: ${MODE_NAMES[m]}.`, () => {
    if (m === "still") {
      if (s.tier !== "still") s.lastTier = s.tier;
      s.tier = "still";
      return;
    }
    if (s.tier === "still") s.tier = s.lastTier || "standard";
    if (m === "animate") {
      if (hasEndFrame(s)) s.endSource = s.endFrame;
      s.endFrame = "none";
    }
    if (m === "end" && !hasEndFrame(s)) {
      const n = nextShot(s);
      s.endFrame = (s.endSource as Shot["endFrame"]) || (s.end.file ? "own" : n ? `shot:${n.id}` : "own");
    }
  });
}

// target: the shot this clip should land on (its first frame), or "own" for a picture drawn for this shot alone.
function setEndSource(id: ItemId, target: Shot | "own") {
  const s = shotById(id);
  const mode: Shot["endFrame"] = target === "own" ? "own" : `shot:${target.id}`;
  if (s.endFrame === mode) return;
  undoable(`Shot ${no(s)}: last frame from ${target === "own" ? "its own picture" : `shot ${no(target)}`}.`, () => {
    s.endFrame = mode;
    s.endSource = mode;
  });
}

function setQuality(id: ItemId, q: Tier) {
  const s = shotById(id);
  if (s.tier === q) return;
  const name =
    (
      {
        hero: "Hero",
        acting: "Acting",
        camera: "Camera (H3 Max)",
        move: "Move (H3 Max)",
        reveal: "Reveal (Kling 4 + references)",
      } as Record<string, string>
    )[q] || "Standard";
  undoable(`Shot ${no(s)}: ${name} quality.`, () => {
    s.tier = q;
    s.lastTier = q;
  });
}

// A clip's resolution, where its model offers more than one (the model list, server/config.ts); else the model's own.
const resOf = (s: Shot): string | undefined => {
  const m = modelInfo(s);
  return s.res && m?.resolutions?.[s.res] ? s.res : m?.defaultRes;
};
function setRes(id: ItemId, res: string) {
  const s = shotById(id);
  if (resOf(s) === res) return;
  undoable(`Shot ${no(s)}: ${res}.`, () => {
    s.res = res;
  });
}

// Start every ready clip now, the same as clicking each one. The server runs them side by side and resumes them
// after a restart, so nothing depends on this tab staying open.
// The button shows each start as it happens ("Starting 3 of 12…"), then "Making 12…" while they run.
async function animateAll() {
  state.confirm = null;
  const ids = P()
    .shots.filter(ready)
    .map(s => s.id);
  const ran = await runBatch(BATCH, ids.length, clipWorking, async begin => {
    for (const id of ids) {
      const s = shotById(id);
      if (!s || !ready(s)) continue;
      begin(id);
      await makeClip(id);
    }
  });
  if (ran)
    toast(`${ids.length} clip${ids.length === 1 ? "" : "s"} started. Each one appears for review when it's done.`);
}

const setShotText = (id: ItemId, change: Partial<Shot>) =>
  edit(
    () => {
      Object.assign(shotById(id), change);
    },
    { rerender: true },
  );

// ↑/↓ (or k/j) move between shots.
export function keydown(e: KeyboardEvent) {
  const p = P(),
    i = p.shots.indexOf(selected());
  const d = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
  if (!d) return false;
  const n = p.shots[i + d];
  if (!n) return true;
  select(n.id);
  return true;
}

// The clip if there is one, otherwise the start frame it will animate from (or, in Still, the frame itself).
function Stage({ shot: s, mode, running }: { shot: Shot; mode: Mode; running?: Job }) {
  const takes = s.clip.takes;
  const caption =
    mode === "still"
      ? "Still: this frame held for the shot (add a camera move in Edit)"
      : running || s.clip.file
        ? null
        : "No clip yet. This is the start frame it animates from.";
  return (
    <div className="studio-pic">
      {running ? (
        <VersionStage
          versions={[]}
          active={null}
          status="working"
          onUse={() => {}}
          empty={null}
          label="Clip"
          id={`clip:${s.id}`}
          workingText={`${running.message}…`}
          workingNote={<span className="note">Clips take 1 to 5 minutes. You can keep working on other clips.</span>}
        />
      ) : mode !== "still" && s.clip.file ? (
        <VersionStage
          versions={takes.map(t => t.file)}
          active={s.clip.file}
          status={s.clip.status === "approved" ? "approved" : "review"}
          onUse={file => clipAct(s.id, "use", file)}
          empty={null}
          label={s.label}
          id={`clip:${s.id}`}
          workingText=""
          what="clip"
          rejected={s.clip.rejected === s.clip.file && s.clip.status === "review"}
          versionNote={file => {
            const t = takes.find(x => x.file === file);
            return t ? (
              <>
                {t.label || "Test mode"} · {money(t.cost)}
              </>
            ) : null;
          }}
          menu={[{ label: "Crop", onClick: () => cropClip(s.id) }]}
        />
      ) : (
        <VersionStage
          versions={finalFile(s.frame) ? [finalFile(s.frame) as string] : []}
          active={finalFile(s.frame)}
          status="approved"
          onUse={() => {}}
          empty={
            <span>
              <b>No start frame yet</b>
            </span>
          }
          label="Start frame"
          id={`frame:${s.id}`}
          workingText=""
          tag={mode === "still" ? undefined : "Start frame"}
          // The same picture, the same ⋯ menu as Frames — everything but Remove, since this isn't the
          // place to leave a shot without the start frame Animate needs.
          menu={[
            { label: "Crop", onClick: () => cropFrame("kf", s.id) },
            { label: "Move something in this picture", onClick: () => moveFrame("kf", s.id) },
            {
              label: P().styleRef === s.frame.file ? "Stop using as style reference" : "Use as style reference",
              onClick: () => setStyleRef("kf", s.id),
            },
          ]}
        />
      )}
      {caption && <p className="note">{caption}</p>}
      {/* Under the picture, like Locations' row of views: this shot's start and last frames. */}
      <FramesRow shot={s} mode={mode} />
    </div>
  );
}

// The start and last frames, small, above the clip. Start opens Frames on this shot; the last frame opens in the
// side panel to make or change, or is added from here.
function FramesRow({ shot: s, mode }: { shot: Shot; mode: Mode }) {
  const endLink = s.endFrame !== "own" ? refOf(s.endFrame) : null,
    nx = endLink && !endLink.end ? shotById(endLink.id) : null,
    end: PanelTarget = { kind: "end", id: String(s.id) };
  return (
    <div className="frames-row">
      <figure className="mini">
        <button
          type="button"
          className="mini-pic"
          onClick={() =>
            go(stepIndex("frames"), undefined, {
              shot: String(s.id),
              back: { step: "animate", shot: String(s.id) },
            })
          }
          title="Open this shot on Frames"
        >
          <Thumbnail src={s.frame.file ? assetUrl(finalFile(s.frame)) : null} label="No start frame">
            <StatusDot status={pictureStatus("kf", s, s.frame)} what="Start frame" />
          </Thumbnail>
        </button>
        <figcaption>Start frame</figcaption>
      </figure>
      {mode !== "still" &&
        s.mid.map((f, i) => {
          const kind = midKindAt(i),
            mid: PanelTarget = { kind, id: String(s.id) };
          return (
            <figure className="mini" key={i}>
              <button
                type="button"
                className="mini-pic"
                onClick={() => openPanel(mid)}
                title={`Open middle frame ${i + 1}`}
              >
                <Thumbnail src={f.file ? assetUrl(f.file) : null} label="Not made yet">
                  <StatusDot status={pictureStatus(kind, s, f)} what={`Middle frame ${i + 1}`} />
                </Thumbnail>
              </button>
              <figcaption>
                Middle frame {i + 1}
                {f.chainLinked === false ? " (unlinked)" : ""}
              </figcaption>
            </figure>
          );
        })}
      {mode !== "still" && (
        <figure className="mini">
          {s.endFrame === "own" ? (
            <button type="button" className="mini-pic" onClick={() => openPanel(end)} title="Open the last frame">
              <Thumbnail src={s.end.file ? assetUrl(s.end.file) : null} label="Not made yet">
                <StatusDot status={pictureStatus("end", s, s.end)} what="Last frame" />
              </Thumbnail>
            </button>
          ) : nx ? (
            <button
              type="button"
              className="mini-pic"
              onClick={() => go(stepIndex("frames"), undefined, { shot: String(nx.id) })}
              title={`Shot ${no(nx)}'s first frame`}
            >
              <Thumbnail src={nx.frame.file ? assetUrl(nx.frame.file) : null} label={`Shot ${no(nx)} has none`} />
            </button>
          ) : (
            <button
              type="button"
              className="mini-pic add"
              onClick={() => {
                setMode(s.id, "end");
                if (!hasEndFrame(s)) openPanel(end);
              }}
            >
              + Add last frame
            </button>
          )}
          <figcaption>
            {nx
              ? `Last frame: shot ${no(nx)}'s first frame`
              : s.endFrame === "own"
                ? "Last frame"
                : "Last frame (optional)"}
          </figcaption>
        </figure>
      )}
    </div>
  );
}

// ---------- beside the clip ----------
// The measured result of a color swap, with a free way to run it again after the plan changes.
function MatteNote({ shot: s }: { shot: Shot }) {
  const t = lastTake(s);
  if (!t || !(t.raw || t.matteFailed)) return null;
  const c = t.matteCheck,
    bad = t.matteFailed
      ? "The color swap failed, so this take is the original. Check ffmpeg is installed."
      : matteWarning(c);
  return (
    <div className="matte-note">
      {c && (
        <p className="note">
          Color swap: {c.keyPct}% key color, {c.fillPct}% exact fill, {c.leftPct}% key left.
        </p>
      )}
      {bad && <p className="note bad">{bad}</p>}
      <button className="btn sm ghost" onClick={() => clipAct(s.id, "rematte")}>
        Redo the color swap
      </button>
    </div>
  );
}

// Directly under the clip, above the motion prompt (the same studio-verdict spot Studio.tsx uses for a picture's
// Approve/Reject): approve this take, or (once approved) say so. A failed attempt shows its error.
const approveClip = (s: Shot) => clipAct(s.id, "approve", undefined, sh => (sh.clip.status = "approved"));
const unapproveClip = (s: Shot) =>
  clipAct(s.id, "unapprove", undefined, sh => (sh.clip.status = sh.clip.file ? "review" : "empty"));
const clearClip = (s: Shot) =>
  clipAct(s.id, "clear", undefined, sh => {
    sh.clip.file = null;
    sh.clip.status = "empty";
  });
// Reject carries its reason in the same request (December): the server refuses an empty one.
const rejectClip = (s: Shot, reason: string) =>
  act(`clip:${s.id}`, () => projectPost(`/clips/${s.id}/action`, { action: "reject", reason }), {
    optimistic: () => {
      const sh = shotById(s.id);
      sh.clip.status = "review";
      sh.clip.rejected = sh.clip.file;
      sh.clip.rejectReason = { reason };
    },
  });
const unrejectClip = (s: Shot) =>
  clipAct(s.id, "unreject", undefined, sh => {
    sh.clip.rejected = null;
    sh.clip.rejectReason = null;
  });
// The ✕ on "Prompt changed" after approval: stays approved, the current motion prompt is now the approved one.
const keepMotion = (s: Shot) => clipAct(s.id, "keep", undefined, sh => (sh.clip.motionUsed = sh.motion || ""));

function ActionBar({ shot: s }: { shot: Shot }) {
  const busy = useStore().busy.has(`clip:${s.id}`),
    n = s.clip.takes.length,
    k = s.clip.takes.findIndex(t => t.file === s.clip.file) + 1,
    which = n > 1 && <span className="note">{`Take ${k || n} of ${n}`}</span>,
    rejected = !!s.clip.file && s.clip.status === "review" && s.clip.rejected === s.clip.file;
  if (s.clip.status === "approved")
    return (
      <>
        <div className="studio-verdict">
          <ApproveButton approved onToggle={() => unapproveClip(s)} disabled={busy} />
          {which}
          <button className="linkbtn" onClick={() => clearClip(s)}>
            Use no clip
          </button>
        </div>
        {motionChanged(s) && (
          <p className="studio-prompt-changed" role="status">
            <b>Prompt changed</b> since this take was approved.
            <button
              type="button"
              className="studio-pc-x"
              aria-label="Keep the approval with the current motion prompt"
              onClick={() => keepMotion(s)}
              disabled={busy}
            >
              ✕
            </button>
          </p>
        )}
      </>
    );
  return (
    <>
      <div className="studio-verdict">
        {rejected ? (
          <button className="btn primary" onClick={() => makeClip(s.id)} disabled={busy}>
            Generate again
          </button>
        ) : (
          <>
            <button className="btn primary" onClick={() => approveClip(s)} disabled={busy}>
              ✓ Approve this take
            </button>
            {s.clip.file && s.clip.status === "review" && (
              <button className="btn" onClick={() => rejectWithReason(reason => rejectClip(s, reason))} disabled={busy}>
                ✕ Reject
              </button>
            )}
          </>
        )}
        {which}
        <button className="btn sm ghost" onClick={() => clearClip(s)} disabled={busy}>
          Use no clip
        </button>
      </div>
      {rejected && (
        <div className="studio-rejected">
          <RejectBar
            rejected
            saved={s.clip.rejectReason}
            onReject={reason => rejectClip(s, reason)}
            onUnreject={() => unrejectClip(s)}
          />
        </div>
      )}
      {s.clip.error && (
        <div className="card-error">
          <b>Last attempt failed.</b> {s.clip.error}
        </div>
      )}
      {s.clip.notice && <p className="note bad">{s.clip.notice}</p>}
      <MatteNote shot={s} />
    </>
  );
}

// A still has no clip to generate or reject, just a look before it counts as approved, the same as a real
// clip's circle in the strip.
function StillActionBar({ shot: s }: { shot: Shot }) {
  const busy = useStore().busy.has(`clip:${s.id}`);
  if (s.clip.status === "approved")
    return (
      <div className="studio-verdict">
        <ApproveButton approved onToggle={() => unapproveClip(s)} disabled={busy} />
      </div>
    );
  return (
    <div className="studio-verdict">
      <button className="btn primary" onClick={() => approveClip(s)} disabled={busy}>
        ✓ Approve this still
      </button>
    </div>
  );
}

function StillSettings({ shot: s }: { shot: Shot }) {
  return (
    <div className="sec">
      <p className="note">Plays as this picture held still for {s.dur}s.</p>
      <label className="f">
        Note for the edit <span className="note">listed in shot_list.txt</span>
        <input
          className="inp"
          value={s.cam || ""}
          onChange={e => setShotText(s.id, { cam: e.target.value })}
          placeholder="e.g. slow push in"
        />
      </label>
    </div>
  );
}

// "camera": a deliberate way to put a shot on H3 Max, next to the quality tiers it sits beside
// here — the same switch a plan sets with tier: "camera"; nothing in Darkroom picks it automatically.
const QUALITIES: [Tier, string, string][] = [
  ["standard", "Standard", "simple moves, no hands on things"],
  ["hero", "Hero", "hands, contact, action"],
  ["acting", "Acting", "faces and expressions"],
  ["camera", "Camera (H3 Max)", "still scene, a real camera path"],
  ["move", "Move (H3 Max)", "whip pans, shakes, hard pushes — the character still moves"],
  ["reveal", "Reveal (Kling 4 + references)", "a pan or push that reveals someone not in the first frame"],
];

// The quality/tier picker, as a dropdown at the foot of the prompt box (model picker, Frames' TierSelect).
function QualitySelect({ shot: s, mode }: { shot: Shot; mode: Mode }) {
  const q = qualityOf(s);
  return (
    <select className="inp" value={q} onChange={e => setQuality(s.id, e.target.value as Tier)} aria-label="Quality">
      {QUALITIES.map(([k, name]) => {
        const pr = priceFor(s, mode, k);
        return (
          <option key={k} value={k}>
            {name} · {money(pr.cost)}
          </option>
        );
      })}
    </select>
  );
}

function whyNotClip(s: Shot) {
  if (!s.frame.file) return "Make the start frame first (Frames).";
  if (s.frame.status !== "approved") return "Approve the start frame first (Frames).";
  if (endMissing(s))
    return s.end.file
      ? "Approve this shot's last frame first: click it above."
      : "This shot lands on a last frame that isn't drawn yet. Click it above to make it.";
  if (!(s.motion || "").trim()) return "Describe what happens first.";
  if (state.health && !state.health.fal) return "Add your fal key first.";
  return "";
}

// "Reveal" tier's reference pictures: labelled thumbnails for each clipRefs entry, "+" to add from
// character sheets, prop sheets, locations and approved frames, "×" to remove. A "shot:" entry warns inline that it
// may copy that frame's pose and props (resolveClipRef names the warning; the plan check repeats it).
function ReferenceStrip({ shot: s }: { shot: Shot }) {
  if (qualityOf(s) !== "reveal") return null;
  const p = P(),
    refs = s.clipRefs || [],
    pickerId = `clipref:${s.id}`,
    open = useStore().refPicker === pickerId;
  const setRefs = (next: string[]) => setShotText(s.id, { clipRefs: next });
  const groups: Group[] = clipRefChoices(p, refs).map(([g, xs]) => [
    g,
    xs.map(x => ({ v: x.v, label: x.label, thumb: x.file })),
  ]);
  const pick = (v: string) => {
    state.refPicker = null;
    render();
    setRefs([...refs, v]);
  };
  return (
    <div className="sec reveal-refs">
      <label className="f">
        Reference pictures <span className="note">sent to Kling 4 as @Image1, @Image2…</span>
      </label>
      <div className="pc-chips">
        {refs.map(ref => {
          const found = resolveClipRef(p, ref);
          return (
            <span
              key={ref}
              className={`pc-chip ${!found ? "is-unset" : ""}`}
              title={found?.warn || found?.label || ref}
            >
              <span className="pc-thumb">
                {found?.file ? (
                  <img src={assetUrl(found.file)} alt="" />
                ) : (
                  <span className="pc-none" aria-hidden="true">
                    ?
                  </span>
                )}
              </span>
              <span className="pc-tag">{found?.label || "gone"}</span>
              {found?.warn && (
                <span className="ref-warn" title={found.warn} aria-label={found.warn}>
                  ⚠
                </span>
              )}
              <button
                type="button"
                className="pc-x"
                onClick={() => setRefs(refs.filter(r => r !== ref))}
                aria-label={`Remove ${found?.label || ref}`}
              >
                ✕
              </button>
            </span>
          );
        })}
        <span className="pc-add">
          <button
            type="button"
            className="pc-add-btn"
            aria-expanded={open}
            onClick={() => {
              state.refPicker = open ? null : pickerId;
              render();
            }}
          >
            + Add reference
          </button>
          {open && (
            <PickerPanel
              groups={groups}
              current={null}
              label="Add a reference picture"
              placeholder="Search pictures…"
              onPick={pick}
            />
          )}
        </span>
      </div>
    </div>
  );
}

// The one place a clip gets made: what happens in it, the quality, and the button.
// Editing the motion and clicking Regenerate is the whole loop. Earlier takes are kept below.
function TakeMaker({ film: p, shot: s }: { film: Film; shot: Shot }) {
  const cp = p.meta?.clipPlans?.[s.id] || {},
    mode = modeOf(s),
    why = whyNotClip(s),
    line = motionLine(p, s),
    dialogue = dialogueAddition(p, s),
    info = modelInfo(s),
    showCamera = !!info;
  // The Generate button's wording (Frames' same generateWording shape): primary and "with the new prompt"
  // once the motion text no longer matches the take in use, not just on the first-ever generate.
  const promptChanged = motionChanged(s),
    goPrimary = !s.clip.file || promptChanged,
    goLabel = !s.clip.file ? "Generate clip" : promptChanged ? "Regenerate with the new prompt" : "Regenerate clip";
  return (
    <div className="sec maker-clip">
      <h3>{s.clip.file ? "Make a new take" : "Make the clip"}</h3>
      {s.reference ? <ReferenceBlock key={s.id} shot={s} /> : <ActItOut key={s.id} shot={s} />}
      <ReferenceModelNote shot={s} />
      <label className="f">
        What happens in this clip <span className="note">{info?.hint || ""}</span>
        {/* Camera as data, merged into the same box as one line: the structured move comes from the
            plan, rendered here as cameraToPrompt's wording; typing over it logs a one-off override on the next
            take. There's no type/direction/distance picker here — Claude sets those through the plan. */}
        <div className="prompt-box">
          {showCamera && (
            <input
              className="inp cam-line"
              type="text"
              aria-label="Camera"
              value={s.camera?.override ?? cp.cameraWording ?? "Locked off."}
              onChange={e =>
                setShotText(s.id, { camera: { ...(s.camera || { type: "locked" }), override: e.target.value } })
              }
            />
          )}
          <textarea
            className="inp prompt-edit"
            rows={5}
            value={s.motion || ""}
            onChange={e => setShotText(s.id, { motion: e.target.value })}
          />
          {/* At the foot of the box, beside Generate (Frames' same pattern): the quality/model picker. */}
          <div className="studio-actions">
            {!s.reference && <QualitySelect shot={s} mode={mode} />}
            <button
              className={`btn studio-go ${goPrimary ? "primary" : ""}`}
              onClick={() => makeClip(s.id)}
              disabled={!!why}
            >
              {goLabel}{" "}
              <span className="cost">
                {money(cp.cost)} · {cp.model}, {cp.billed}s
              </span>
            </button>
          </div>
        </div>
      </label>
      {why && <p className="note bad studio-why">{why}</p>}
      {dialogue && <p className="note">Added to this clip: “{dialogue}”</p>}
      <ReferenceStrip shot={s} />
      {line ? (
        <p className="note">Added to this clip: “{line}”</p>
      ) : (
        <p className="note bad">
          No clip style yet, so anything that enters the frame may come out photographic.{" "}
          <button type="button" className="linkbtn" onClick={() => openFilmSettings("style")}>
            Add one in Film settings
          </button>
        </p>
      )}
      {info?.cameraFixed && (
        <label className="check">
          <input
            type="checkbox"
            checked={!!s.camLocked}
            onChange={e => setShotText(s.id, { camLocked: e.target.checked })}
          />{" "}
          Keep the camera still
        </label>
      )}
      {(qualityOf(s) === "hero" || qualityOf(s) === "acting") && (
        <label className="check">
          <input
            type="checkbox"
            checked={!!s.clipSheet}
            onChange={e => setShotText(s.id, { clipSheet: e.target.checked })}
          />{" "}
          Send character/prop sheets
          <span className="note">
            {qualityOf(s) === "acting"
              ? " — Kling 4 has no reference parameter, so this reroutes to Kling 4 Reference, same price"
              : " — Kling 3 Pro's own reference parameter, same price"}
          </span>
        </label>
      )}
      {!s.reference && <Resolutions shot={s} />}
    </div>
  );
}

// Only where the shot's model offers more than one resolution. The price is this clip's at each.
function Resolutions({ shot: s }: { shot: Shot }) {
  const m = modelInfo(s),
    options = Object.keys(m?.resolutions || {}),
    on = resOf(s);
  if (options.length < 2) return null;
  return (
    <div className="seg" role="radiogroup" aria-label="Resolution">
      {options.map(r => (
        <button
          key={r}
          className={on === r ? "on" : ""}
          role="radio"
          aria-checked={on === r}
          onClick={() => setRes(s.id, r)}
        >
          {r} <small>{money(billFor(m, s.dur, r).cost)}</small>
        </button>
      ))}
    </div>
  );
}

// ---------- shot setup ----------
function Modes({ shot: s, mode }: { shot: Shot; mode: Mode }) {
  const options: [Mode, string, string][] = [
    ["still", "Still", "The key frame held still for the shot's length. Nothing moves; add a camera move in Edit."],
    ["animate", "Animate", "AI brings the key frame to life, following your motion description."],
    [
      "end",
      "Animate to a last frame",
      "AI moves from the first frame to a last frame you choose. Use it when the character has to end up somewhere exact.",
    ],
  ];
  return (
    <div className="modes" role="radiogroup" aria-label="How this shot moves">
      {options.map(([m, name, desc]) => {
        const pr = priceFor(s, m),
          on = m === mode;
        return (
          <button
            key={m}
            className={`mode ${on ? "on" : ""}`}
            role="radio"
            aria-checked={on}
            onClick={() => setMode(s.id, m)}
          >
            <span className="mode-t">{name}</span>
            <span className="mode-d">{desc}</span>
            <span className="mode-p">{m === "still" ? "Free" : `${money(pr.cost)} · ${pr.label}, ${pr.billed}s`}</span>
          </button>
        );
      })}
    </div>
  );
}

function SwitchTo({ shot: s, mode, children }: { shot: Shot; mode: Mode; children: ReactNode }) {
  return (
    <button className="btn sm" onClick={() => setMode(s.id, mode)}>
      {children}
    </button>
  );
}

// Hints that save money before you click. They only suggest; you choose.
function Warnings({ shot: s, mode }: { shot: Shot; mode: Mode }) {
  if (s.clip.status === "approved" || mode !== "animate") return null;
  const end = priceFor(s, "end"),
    more = end.cost - priceFor(s, "animate").cost;
  const toEnd = (
    <SwitchTo shot={s} mode="end">
      Switch to “Animate to a last frame” <span className="cost">{more > 0 ? "+" + money(more) : money(end.cost)}</span>
    </SwitchTo>
  );
  if (cameraOnly(s.motion))
    return (
      <div className="warn">
        <b>Only the camera moves in this description.</b> “Still” plus a camera move in Edit does that for free, and
        video models often warp still scenes.
        <br />
        <SwitchTo shot={s} mode="still">
          Switch to Still + camera move <span className="cost">free</span>
        </SwitchTo>
      </div>
    );
  if (needsDestination(s.motion))
    return (
      <div className="warn">
        <b>The character has to end up somewhere.</b> Without a last frame the model guesses the path. “Animate to a
        last frame” lets it see the destination.
        <br />
        {toEnd}
      </div>
    );
  if (hasAction(s.motion))
    return (
      <div className="warn">
        <b>This is an action shot.</b> Animators work pose to pose: the key frame is the first pose, a last frame shows
        the end pose, and the model only fills in between. Action without an end pose is where most failed takes came
        from.
        <br />
        {toEnd}
      </div>
    );
  return null;
}

function LastFrameSettings({ shot: s }: { shot: Shot }) {
  const n = nextShot(s),
    endLink = s.endFrame !== "own" ? refOf(s.endFrame) : null,
    linked = endLink && !endLink.end ? shotById(endLink.id) : null,
    // Set from here, this always points at the shot right after - a different one only if shots were reordered or
    // reassigned since (by a plan, or Darkroom's own one-time "next" migration). Shown as its own option so the
    // real, current link is never hidden behind a label that no longer matches it.
    other = linked && linked !== n ? linked : null,
    src = linked === n ? "next" : linked ? "other" : "own",
    busy = useStore().busy.has(`end:${s.id}`),
    hist = earlierVersions(s.end).map(v => v.file);
  return (
    <div className="sec">
      <h3>Last frame</h3>
      <div className="seg" role="radiogroup" aria-label="Where the last frame comes from">
        {n && (
          <button
            className={src === "next" ? "on" : ""}
            role="radio"
            aria-checked={src === "next"}
            onClick={() => setEndSource(s.id, n)}
          >
            Shot {no(n)}'s first frame
          </button>
        )}
        {other && (
          <button className="on" role="radio" aria-checked="true" onClick={() => setEndSource(s.id, other)}>
            Shot {no(other)}'s first frame
          </button>
        )}
        <button
          className={src === "own" ? "on" : ""}
          role="radio"
          aria-checked={src === "own"}
          onClick={() => setEndSource(s.id, "own")}
        >
          A picture made for this shot
        </button>
      </div>
      {linked ? (
        <p className="note">
          The clip lands exactly on shot {no(linked)}'s first frame, so the cut between them is seamless.
        </p>
      ) : (
        <>
          <label className="f">
            Describe the last frame <span className="note">used when you draw it</span>
            <textarea
              className="inp"
              rows={3}
              value={s.endPrompt || ""}
              onChange={e => setShotText(s.id, { endPrompt: e.target.value })}
              placeholder="e.g. Same view. She stands at the foot of the stairs, right foot on the first step."
            />
          </label>
          <div className="row-btns">
            <button className="btn sm" onClick={() => endFrameAct(s.id, "generate")} disabled={busy || !s.frame.file}>
              {s.end.file ? "Redraw the last frame" : "Draw the last frame"}{" "}
              <span className="cost">{money(imageRate())}</span>
            </button>
            <label className="btn sm ghost" htmlFor={`end-up-${s.id}`}>
              Upload a picture…
            </label>
            <FileInput id={`end-up-${s.id}`} accept="image/*" onFile={f => uploadEnd(s.id, f)} />
          </div>
          <p className="note">
            Drawn from the first frame, so the place and style match.
            {s.end.file
              ? " Redrawing keeps the old one below. Click it above for small fixes and earlier versions."
              : ""}
          </p>
          {cameraTravels(s) && (
            <div className="warn">
              <b>The camera moves in this shot.</b> An image model can't move the camera, so a drawn last frame keeps
              the first frame's viewpoint and won't match the move. Push-ins and pull-backs are fine; otherwise animate
              without a last frame.
            </div>
          )}
          {hist.length > 0 && (
            <div className="vstrip small">
              {hist.map(f => (
                <button
                  key={f}
                  className="vthumb"
                  onClick={() => endFrameAct(s.id, "use", f)}
                  title="Use this last frame again"
                >
                  <img src={assetUrl(f)} alt="" loading="lazy" />
                  <span>Use again</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// How the shot is set up (still / animate / to a last frame, and the last frame). Set when the film is planned,
// so it stays folded away; the summary says what it is now.
function Setup({ shot: s, mode }: { shot: Shot; mode: Mode }) {
  const label = priceFor(s, mode).label,
    link = s.endFrame !== "own" ? refOf(s.endFrame) : null,
    linked = link && !link.end ? shotById(link.id) : null,
    where = mode === "end" ? (linked ? ` · lands on shot ${no(linked)}` : " · its own last frame") : "";
  return (
    <Panel
      id={`setup:${s.id}`}
      className="sec setup"
      summary={
        <>
          Shot setup{" "}
          <span className="note">
            {MODE_NAMES[mode]}
            {mode === "still" ? "" : ` · ${label}`}
            {where}
          </span>
        </>
      }
    >
      <h3>How this shot moves</h3>
      <Modes shot={s} mode={mode} />
      <Warnings shot={s} mode={mode} />
      {mode === "end" && <LastFrameSettings shot={s} />}
    </Panel>
  );
}

function Inspector({ film: p, shot: s }: { film: Film; shot: Shot }) {
  const i = no(s),
    mode = modeOf(s),
    running = job(s);
  return (
    <section className="inspector panel" aria-label={`Clip ${i}`}>
      <div className="studio-card">
        <div className="studio">
          <header className="studio-head">
            <div>
              <span className="studio-meta">
                Clip {i} of {p.shots.length} · {s.dur}s
              </span>
              <h3 className="ctitle">{s.label}</h3>
              {s.vo && <p className="vo">“{s.vo}”</p>}
            </div>
            <span className={`chip ${status(s)[0]}`}>{status(s)[1]}</span>
          </header>
          <Stage shot={s} mode={mode} running={running} />
          <div className="studio-side">
            {mode !== "still" && s.clip.file && !running && <ActionBar shot={s} />}
            {mode !== "still" && !s.clip.file && s.clip.error && (
              <div className="card-error">
                <b>Last attempt failed.</b> {s.clip.error}
              </div>
            )}
            {mode === "still" ? (
              <>
                <StillActionBar shot={s} />
                <StillSettings shot={s} />
              </>
            ) : (
              s.clip.status !== "approved" && !running && <TakeMaker film={p} shot={s} />
            )}
          </div>
        </div>
      </div>
      <Setup shot={s} mode={mode} />
    </section>
  );
}

export function Page() {
  const p = useFilm(),
    { confirm, health } = useStore();
  const s = currentShot(p);
  const plans = p.meta?.clipPlans || {},
    todo = p.shots.filter(ready),
    cost = todo.reduce((a, s) => a + (plans[s.id]?.cost || 0), 0),
    keysMissing = health && !health.fal,
    all = done(p),
    making = batchText(BATCH, clipWorking);
  return (
    <Workspace shot={s}>
      <h1 className="sr-only">Animate</h1>
      <div className="studio-page-bar">
        <div className="actions">
          {making ? (
            <button className="btn sm" disabled aria-busy="true">
              <Spin /> {making}
            </button>
          ) : (
            todo.length > 0 && (
              <button
                className="btn sm"
                onClick={() => {
                  state.confirm = "animateAll";
                  render();
                }}
                disabled={!!keysMissing}
              >
                Generate {todo.length} remaining clip{todo.length === 1 ? "" : "s"}{" "}
                <span className="cost">{money(cost)}</span>
              </button>
            )
          )}
          <button className="btn sm" onClick={() => go(stepIndex("edit"))}>
            {all ? "Continue to Edit" : "Edit anyway"}
          </button>
        </div>
      </div>
      {keysMissing && (
        <div className="card-error wide">
          No fal key yet. Add <code>FAL_KEY=…</code> to the <code>.env</code> file, then restart the server.
        </div>
      )}
      {confirm === "animateAll" && !making && (
        <Confirm
          text={
            <>
              Generate {todo.length} clips for about <b>{money(cost)}</b>? They all start now and run on the server side
              by side, so you can leave or refresh this page; each one shows up for review when it's done.
            </>
          }
          yes={`Generate ${todo.length}`}
          onYes={animateAll}
        />
      )}
      {!s ? (
        <div className="empty-state">
          <b>No shots yet.</b>
          <p className="note">Add one with + in the timeline below, or write the shot list on Story.</p>
        </div>
      ) : (
        <Inspector film={p} shot={s} />
      )}
    </Workspace>
  );
}
