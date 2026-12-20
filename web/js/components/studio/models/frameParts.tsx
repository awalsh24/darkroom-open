// The parts of a shot's start frame that only a frame has, shown in the studio's frame slots: the zoom
// controls, when this frame's start crops and redraws the previous one, and the button that draws the previous
// shot's last frame when this one waits on it. What it starts from and its continuity picture are chips on the
// prompt box itself, not separate controls here.
import { numberOf, prevOf } from "/shared/frames.js";
import { stepIndex } from "/shared/steps.js";
import { money } from "../../../util.js";
import { go } from "../../../navigate.js";
import { useStore } from "../../../react/useFilm.js";
import { Spin } from "../../../react/fields.js";
import { ZoomPicker } from "../../ZoomPicker.js";
import { endFrameAct } from "../../frameActions.js";
import { imageRate } from "../../picture.js";
import type { Film, Shot } from "../../../../../shared/types.js";

// Under the picture, like the chain row: the zoom controls, when this frame starts by cropping and
// redrawing the previous one.
export function FrameControls({ shot: s, zoom }: { shot: Shot; zoom: boolean }) {
  return zoom ? (
    <div className="frame-controls">
      <ZoomPicker shot={s} />
    </div>
  ) : null;
}

// When this frame waits on the previous shot's last frame, make it right here.
export function DrawPrevious({ film: p, shot }: { film: Film; shot: Shot }) {
  const prev = prevOf(p, shot) as Shot,
    n = numberOf(p, prev),
    busy = useStore().busy.has(`end:${prev.id}`);
  if (!prev.frame.file)
    return (
      <button
        type="button"
        className="btn sm"
        onClick={() => go(stepIndex("frames"), `kf-${prev.id}`, { shot: String(prev.id) })}
      >
        Go to shot {n}: it needs a first frame
      </button>
    );
  return (
    <button type="button" className="btn sm" onClick={() => endFrameAct(prev.id, "generate")} disabled={busy}>
      {busy ? (
        <>
          <Spin /> Drawing…
        </>
      ) : (
        `Draw shot ${n}'s last frame`
      )}{" "}
      <span className="cost">{money(imageRate())}</span>
    </button>
  );
}
