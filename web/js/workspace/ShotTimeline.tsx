// The shots along the bottom of Frames and Animate, in order. Click to select (shared by both pages); + before,
// between and after every shot adds a new empty one there; ✕ removes one (asking first if it has a picture or clip);
// drag a shot to move it. One dot under each on Frames (its frame); on Animate, a second dot for its clip too.
// ← and → step through the shots.
// On Frames (scope "picture"), a shot with middle frames or a last frame shows its whole chain here too
// (same-size tiles): tiles the same size as the start frame, a chain-link icon before each one
// (linked or not — unlinking skips just that one, nothing is lost), and a "+" to insert a middle frame. Clicking any
// tile opens it in the studio, the way the start tile already does; the big picture above still has the fuller
// chain (frame.tsx's ChainRow) for reading and approving it. Animate (scope "clip") skips the chain here: each
// shot's first and last frame already show under its prompt box (animate.tsx's FramesRow), so repeating the whole
// chain along the bottom just for Animate added nothing.
import { StripHandle } from "./stripSize.js";
import { Fragment, useLayoutEffect, useRef } from "react";
import { finalFile } from "/shared/frames.js";
import { MAX_MID_FRAMES } from "/shared/clips.js";
import { assetUrl, state } from "../store.js";
import { useFilm } from "../react/useFilm.js";
import { selectShot } from "../navigate.js";
import { deleteShot } from "../components/CardHead.js";
import { addFrame } from "../components/reorder.js";
import {
  addMidFrame,
  deleteEndFrame,
  deleteMidFrame,
  setEndFrame,
  setMidLinked,
  useFollowingAsEnd,
} from "../components/frameActions.js";
import { endOpen, midOpenIndex, openEnd, openMid } from "../components/studio/models/frame.js";
import { IconButton } from "../ui/Button.js";
import { StatusDot, Thumbnail } from "../ui/Media.js";
import { clipStatus, pictureStatus } from "./status.js";
import { shotNeedsReview, shotReviewCount, type ShotReviewScope } from "./review.js";
import { ReviewBadge } from "./ReviewBadge.js";
import { useStripKeys } from "./useStripKeys.js";
import type { Shot } from "../../../shared/types.js";

// Between two adjacent shots: when the one on the right already has a picture and the one on the left has no last
// frame yet, offer to make the right one's picture the left shot's last frame - a reassignment, not a redraw, for
// inserting a new shot before an already-built one and chaining them.
function UseNextAsEnd({ prev, next, n }: { prev: Shot; next: Shot; n: number }) {
  if (prev.endFrame === "own" || !next.frame.file) return null;
  const title = `Use shot ${n + 1}'s picture as shot ${n}'s last frame`;
  return (
    <button
      type="button"
      className="tl-use-next-end"
      onClick={() => useFollowingAsEnd(prev.id, next.id)}
      title={title}
      aria-label={title}
    >
      ⛓
    </button>
  );
}

function Insert({ after, n }: { after: string | null; n: number }) {
  return (
    <button
      type="button"
      className="tl-insert"
      onClick={() => {
        const id = addFrame(after);
        if (id) selectShot(id);
      }}
      aria-label={after === null ? "Add a shot at the start" : `Add a shot after shot ${n}`}
      title={after === null ? "Add a shot at the start" : `Add a shot after shot ${n}`}
    >
      +
    </button>
  );
}

// The chain-link icon before a mid or end tile: filled when linked (sent to Animate), open when not.
function ChainLink({ linked, onToggle, title }: { linked: boolean; onToggle: () => void; title: string }) {
  return (
    <button
      type="button"
      className={`tl-link ${linked ? "" : "is-off"}`}
      onClick={e => {
        e.stopPropagation();
        onToggle();
      }}
      aria-pressed={linked}
      title={title}
    >
      {linked ? "⛓" : "⛓​✕"}
    </button>
  );
}

// The tiles after a shot's start frame, the same size as it: its middle frames, then its last frame if it has one, plus a "+" to
// insert another middle frame while there's room.
function Chain({ s, n }: { s: Shot; n: number }) {
  if (s.tier === "still" || (!s.mid.length && s.endFrame !== "own")) return null;
  const id = String(s.id),
    room = s.mid.length < MAX_MID_FRAMES,
    openMid_ = midOpenIndex(id);
  const open = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    selectShot(s.id);
    fn();
  };
  return (
    <span className="tl-chain">
      {s.mid.map((f, i) => (
        <Fragment key={i}>
          <ChainLink
            linked={f.chainLinked !== false}
            onToggle={() => setMidLinked(s.id, i, f.chainLinked === false)}
            title={
              f.chainLinked === false
                ? `Middle frame ${i + 1}: unlinked, not sent to Animate`
                : `Middle frame ${i + 1}: linked`
            }
          />
          <span className="tl-chain-item">
            <button
              type="button"
              className={`tl-chain-pick ${openMid_ === i ? "on" : ""}`}
              onClick={open(() => openMid(id, i))}
              title={`Shot ${n}'s middle frame ${i + 1}`}
            >
              <Thumbnail src={f.file ? assetUrl(f.file) : null} label="" className="tl-mini" />
            </button>
            <IconButton
              className="tl-chain-x"
              label={`Delete middle frame ${i + 1} and its pictures`}
              onClick={e => {
                e.stopPropagation();
                deleteMidFrame(s.id, i).then(() => {
                  if (openMid_ === i) openMid(id, null);
                  else if (openMid_ !== null && openMid_ > i) openMid(id, openMid_ - 1);
                });
              }}
            >
              ✕
            </IconButton>
          </span>
        </Fragment>
      ))}
      {room && (
        <button
          type="button"
          className="tl-chain-add"
          onClick={e => {
            e.stopPropagation();
            selectShot(s.id);
            addMidFrame(s.id, s.mid.length).then(() => openMid(id, s.mid.length));
          }}
          title="Add a middle frame"
          aria-label={`Add a middle frame to shot ${n}`}
        >
          +
        </button>
      )}
      {s.endFrame === "own" && (
        <>
          <ChainLink linked onToggle={() => setEndFrame(s.id, "none")} title="Last frame: linked" />
          <span className="tl-chain-item">
            <button
              type="button"
              className={`tl-chain-pick ${endOpen(id) ? "on" : ""}`}
              onClick={open(() => openEnd(id, true))}
              title={`Shot ${n}'s last frame`}
            >
              <Thumbnail src={s.end.file ? assetUrl(s.end.file) : null} label="" className="tl-mini" />
            </button>
            <IconButton
              className="tl-chain-x"
              label="Delete the last frame and its pictures"
              onClick={e => {
                e.stopPropagation();
                deleteEndFrame(s.id).then(() => endOpen(id) && openEnd(id, false));
              }}
            >
              ✕
            </IconButton>
          </span>
        </>
      )}
    </span>
  );
}

// `scope` says what this strip's "N to review" means: the frame chain on Frames, the clip on Animate — the two
// pages that share this component but review different things.
export function ShotTimeline({ current, scope }: { current: Shot | null; scope: ShotReviewScope }) {
  const p = useFilm(),
    row = useRef<HTMLDivElement>(null),
    filtering = !!state.reviewFilter,
    showChain = scope === "picture",
    // Shot numbers (i) always count the real position, filtered or not — "Shot 3" means the same shot either way.
    shown = p.shots.map((s, i) => ({ s, i })).filter(x => !filtering || shotNeedsReview(scope, x.s));
  // Every tile ← and → should land on: a shot's start frame, then its middle frames and last frame if it has a chain
  // (Chain, below) — not just shots, which used to skip straight over a shot's own middle/last frames entirely.
  // Keys match state.viewing's own format (frame.tsx's endKey/midKey) so the current one falls out for free.
  const tileKey = (s: Shot): string[] => {
    const id = String(s.id);
    if (!showChain || s.tier === "still") return [id];
    return [id, ...s.mid.map((_, i) => `kf:${id}:mid${i}`), ...(s.endFrame === "own" ? [`kf:${id}:end`] : [])];
  };
  useStripKeys(
    shown.flatMap(x => tileKey(x.s)),
    state.viewing || (current ? String(current.id) : null),
    key => {
      const m = /^kf:(.+):(end|mid)(\d*)$/.exec(key);
      if (!m) return selectShot(key);
      const [, id, kind, idx] = m;
      selectShot(id);
      if (kind === "end") openEnd(id, true);
      else openMid(id, Number(idx));
    },
  );
  // Keep the selected shot in view by scrolling the strip only, never the page.
  useLayoutEffect(() => {
    const strip = row.current,
      on = strip?.querySelector<HTMLElement>(".tl-shot.on");
    if (!strip || !on) return;
    const a = on.offsetLeft - strip.offsetLeft,
      b = a + on.offsetWidth;
    if (a < strip.scrollLeft) strip.scrollLeft = a - 24;
    else if (b > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = b - strip.clientWidth + 24;
  }, [current?.id]);
  return (
    <nav className="shot-timeline" aria-label="Shots">
      <StripHandle />
      <span className="tl-label">
        Shots <b>{p.shots.length}</b>
      </span>
      <ReviewBadge count={shotReviewCount(p, scope)} />
      <div className="tl-row" ref={row}>
        {!filtering && <Insert after={null} n={0} />}
        {shown.map(({ s, i }, idx) => {
          const on = s === current,
            next = shown[idx + 1]?.s,
            id = String(s.id),
            // Only the start frame's own thumb highlights when it's the one actually open - a mid or last frame
            // open on the same shot (Chain, below) gets the highlight instead, never both at once.
            startOn = on && midOpenIndex(id) === null && !endOpen(id);
          return (
            <Fragment key={s.id}>
              <div className={`tl-shot ${on ? "on" : ""}`} data-key={`kf:${s.id}`} draggable data-drag={`kf:${s.id}`}>
                <span className="tl-main">
                  <span className="tl-start">
                    <button
                      type="button"
                      className={`tl-pick ${startOn ? "on" : ""}`}
                      onClick={() => selectShot(s.id)}
                      aria-current={on ? "true" : undefined}
                      title={`Shot ${i + 1}: ${s.label}`}
                    >
                      <Thumbnail src={s.frame.file ? assetUrl(finalFile(s.frame)) : null} label="">
                        <span className="tl-n">{i + 1}</span>
                      </Thumbnail>
                    </button>
                    {/* Anchored to the start thumbnail alone, not the whole (chain-widened) shot box - a wide chain
                        used to push this past its own tile and under the next shot or insert button. */}
                    <IconButton className="tl-x" label={`Remove shot ${i + 1}`} onClick={() => deleteShot(s)}>
                      ✕
                    </IconButton>
                  </span>
                  {showChain && <Chain s={s} n={i + 1} />}
                </span>
                <span className="tl-dots">
                  <StatusDot status={pictureStatus("kf", s, s.frame)} what={`Shot ${i + 1} frame`} />
                  {scope === "clip" && <StatusDot status={clipStatus(s)} what={`Shot ${i + 1} clip`} />}
                </span>
              </div>
              {!filtering && showChain && next && <UseNextAsEnd prev={s} next={next} n={i + 1} />}
              {!filtering && <Insert after={String(s.id)} n={i + 1} />}
            </Fragment>
          );
        })}
      </div>
      <span className="tl-key" aria-hidden="true">
        <span className="tl-key-item">
          <span className="sdot s-approved"></span> approved
        </span>
        <span className="tl-key-item">
          <span className="sdot s-review"></span> review
        </span>
        <span className="tl-key-item">
          <span className="sdot s-stale"></span> out of date
        </span>
        <span className="tl-key-item">
          <span className="sdot s-rejected"></span> rejected
        </span>
        <span className="tl-key-item">
          <span className="sdot s-failed"></span> failed
        </span>
      </span>
    </nav>
  );
}
