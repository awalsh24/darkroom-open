// Frames: the same studio as Locations and Characters, one shot's start frame at a time. Every shot runs
// along the bottom; the References pane on the left (collapsed until opened) holds every picture a shot can send. A
// new angle or a changed location opens in the side panel, so you never leave the shot you're on.
import { useEffect, useState } from "react";
import { stepIndex } from "/shared/steps.js";
import { spokenLines } from "/shared/clips.js";
import { useFilm } from "../react/useFilm.js";
import { assetUrl, edit } from "../store.js";
import { get } from "../api.js";
import { go, selectShot } from "../navigate.js";
import { Action } from "../ui/Action.js";
import { fillAll } from "../components/frameActions.js";
import { BulkBar } from "../components/studio/BulkBar.js";
import { PlaceIcon, StudioEmpty } from "../components/studio/StudioEmpty.js";
import { StudioFor } from "../components/studio/StudioFor.js";
import { StudioPage } from "../components/studio/StudioPage.js";
import { frameBulkItems, frameBulkWorking } from "../components/studio/models/frame.js";
import { RefPane } from "../workspace/RefPane.js";
import { ShotTimeline } from "../workspace/ShotTimeline.js";
import { currentShot } from "../workspace/actions.js";
import { addFrame } from "../components/reorder.js";
import { keyframesDone } from "./frames/Keyframes.js";
import { stripDirections } from "../editor/contract.js";
import type { Film, Shot } from "../../../shared/types.js";

export const key = "frames";
export const title = "Frames";
export const done = (p: Film) => keyframesDone(p);

// Frames approved: on to Animate.
function continueToAnimate() {
  edit(p => {
    p.approvals.keyframes = true;
  });
  go(stepIndex("animate"));
}

function PageActions({ film: p }: { film: Film }) {
  const approved = p.shots.filter(x => x.frame.status === "approved").length,
    all = keyframesDone(p);
  return (
    <BulkBar
      batchKey="fill:kf"
      noun={["frame", "frames"]}
      items={frameBulkItems(p)}
      isWorking={frameBulkWorking}
      onFill={() => fillAll("kf")}
    >
      <Action onClick={continueToAnimate} disabled={!all}>
        {all ? "Continue" : `${approved} of ${p.shots.length} approved`}
      </Action>
    </BulkBar>
  );
}

// Whether this shot's line already has a voiceover take (the Edit step's library) — fetched lightly
// on its own, rather than loading the whole Edit module here just to answer one question Frames needs too.
function useLineAudio(p: Film, shot: Shot | undefined, text: string | undefined) {
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    setFile(null);
    if (!shot || !text) return;
    let live = true;
    get(`/api/projects/${encodeURIComponent(p.id)}/edit`)
      .then((r: { library?: { origin?: string; text?: string; shotId?: string | number; file: string }[] }) => {
        if (!live) return;
        const take = (r.library || [])
          .filter(m => m.origin === "vo" && m.text === text && String(m.shotId ?? "") === String(shot.id))
          .pop();
        if (take) setFile(take.file);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [p.id, shot?.id, text]);
  return file;
}

function ShotLine({ p, shot }: { p: Film; shot: Shot }) {
  const line = spokenLines(p, shot.vo)[0];
  const file = useLineAudio(p, shot, line?.text);
  if (!line) return null;
  return (
    <button
      type="button"
      className="frames-line"
      disabled={!file}
      title={file ? "Play this line" : "No voiceover take for this line yet"}
      onClick={() => file && new Audio(assetUrl(file)).play()}
    >
      <span className="frames-line-play" aria-hidden="true">
        ▶
      </span>
      <span className="frames-line-who">{line.speaker.toUpperCase()}</span>
      {stripDirections(line.text)}
    </button>
  );
}

export function Page() {
  const p = useFilm(),
    s = currentShot(p);
  return (
    <StudioPage
      title="Frames"
      bin={<RefPane shot={s} />}
      strip={<ShotTimeline current={s} scope="picture" />}
      bulk={p.shots.length ? <PageActions film={p} /> : undefined}
    >
      {s ? (
        <div className="studio-card">
          <StudioFor key={s.id} target={{ kind: "kf", id: String(s.id) }} />
          <ShotLine p={p} shot={s} />
        </div>
      ) : (
        <StudioEmpty
          icon={<PlaceIcon />}
          title="No shots yet"
          body="Add the first shot here, or write the shot list on Story."
          action={{
            label: "+ Add a shot",
            onClick: () => {
              const id = addFrame(null);
              if (id) selectShot(id);
            },
          }}
        />
      )}
    </StudioPage>
  );
}
