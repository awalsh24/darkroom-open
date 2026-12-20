// The shot list: every shot in order (who's in it, where, what happens, how it ends and cuts to the next), as cards with +
// between them. The Walkthrough shows it over any page; Story no longer does.
import { Fragment, useEffect, useRef } from "react";
import { finalFile, realSettings, refOf } from "/shared/frames.js";
import { shotCharIds, charById, nameOf } from "/shared/cast.js";
import { stepIndex } from "/shared/steps.js";
import { money, pad, fmtT } from "../util.js";
import { go } from "../navigate.js";
import { CardX } from "../components/CardHead.js";
import {
  ActionField,
  FILM_EDITS,
  SecondsField,
  TierSelect,
  VoField,
  type ShotEdits,
} from "../components/ShotFields.js";
import { assetUrl } from "../store.js";
import { StatusDot } from "../ui/Media.js";
import { clipStatus, pictureStatus } from "../workspace/status.js";
import type { Film, Shot } from "../../../shared/types.js";

function endsAuto(p: Film, s: Shot, i: number) {
  const n = p.shots[i + 1];
  if (s.endFrame === "own") return "Lands on its own last frame";
  const link = refOf(s.endFrame),
    target = link && !link.end && p.shots.find(x => String(x.id) === link.id);
  if (target) {
    const m = p.shots.indexOf(target) + 1;
    return `Lands on frame ${m}'s picture`;
  }
  return n ? `Cut to frame ${i + 2}` : "Last shot";
}

function who(p: Film, s: Shot) {
  const ids = shotCharIds(s),
    end = shotCharIds(s, { end: true }),
    names = (list: string[]) =>
      list
        .map(id => {
          const c = charById(p, id);
          return c ? nameOf(c) : id;
        })
        .join(", ");
  if (!ids.length) return "Nobody in frame";
  return end.join() !== ids.join() ? `${names(ids)} → ${names(end)}` : names(ids);
}

// The shot's place in the story: its label (any words, typed here), its scene (a short tag so a scene's own shots can
// be told apart, e.g. "dinner", "act3-party" — a returning character only has to build on an earlier frame within the
// same one) and any plant set up or paid off here (Plants, above the shots on Story).
function StoryNote({ film: p, shot: s, n, edits }: { film: Film; shot: Shot; n: number; edits: ShotEdits }) {
  const lines = (p.plants || [])
    .flatMap(x => [
      String(x.shot) === String(s.id) ? `Plant: ${x.what || "unnamed"}` : "",
      String(x.paidBy) === String(s.id) ? `Pays off: ${x.what || "unnamed"}` : "",
    ])
    .filter(Boolean);
  return (
    <div className="story-note">
      <div className="story-fields">
        <input
          className="inp story-beat"
          value={s.beat || ""}
          onChange={e => edits.change(s, { beat: e.target.value }, false)}
          placeholder="Story label: this shot's place in the story"
          aria-label={`Shot ${n} story label`}
        />
        <input
          className="inp story-scene"
          value={s.scene || ""}
          onChange={e => edits.change(s, { scene: e.target.value }, false)}
          placeholder="Scene (optional)"
          aria-label={`Shot ${n} scene`}
        />
      </div>
      {lines.map(l => (
        <span key={l}>{l}</span>
      ))}
    </div>
  );
}

// Add a shot at this spot; the shots after it move down one number.
const AddHere = ({ after, edits }: { after: string; edits: ShotEdits }) => (
  <button className="add-between" onClick={() => edits.add(after)} title="Add a shot here" aria-label="Add a shot here">
    + Add a shot here
  </button>
);

// The shot as it stands: an empty box before any picture, then its frame, then its clip playing (muted, on a loop) once
// there is one. Clips only play while on screen. Click it to open the shot on Frames, or on Animate once it has a clip.
function ShotPicture({ shot: s, n, edits }: { shot: Shot; n: number; edits: ShotEdits }) {
  const video = useRef<HTMLVideoElement>(null),
    clip = s.tier !== "still" && s.clip.file && s.clip.file.endsWith(".mp4") ? s.clip.file : null,
    frame = s.frame.file ? finalFile(s.frame) : null;
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const io = new IntersectionObserver(([e]) => (e.isIntersecting ? v.play().catch(() => {}) : v.pause()));
    io.observe(v);
    return () => io.disconnect();
  }, [clip]);
  const open = () => edits.leave(() => go(stepIndex(clip ? "animate" : "frames"), undefined, { shot: String(s.id) }));
  return (
    <figure className="shot-pic">
      <button
        type="button"
        className="shot-pic-box"
        onClick={open}
        title={`Open shot ${n} on ${clip ? "Animate" : "Frames"}`}
      >
        {clip ? (
          <video
            ref={video}
            src={assetUrl(clip)}
            muted
            loop
            playsInline
            preload="none"
            poster={frame ? assetUrl(frame) : undefined}
          />
        ) : frame ? (
          <img src={assetUrl(frame)} alt="" loading="lazy" />
        ) : (
          <span className="note">No frame yet</span>
        )}
      </button>
      <figcaption className="shot-pic-dots">
        <StatusDot status={pictureStatus("kf", s, s.frame)} what={`Shot ${n} frame`} />
        <StatusDot status={clipStatus(s)} what={`Shot ${n} clip`} />
        <span className="note">{clip ? "Clip" : frame ? "Frame" : ""}</span>
      </figcaption>
    </figure>
  );
}

interface ShotCardProps {
  film: Film;
  shot: Shot;
  i: number;
  start: number;
  edits: ShotEdits;
}

function ShotCard({ film: p, shot: s, i, start, edits }: ShotCardProps) {
  const n = i + 1,
    plan = p.meta?.clipPlans?.[s.id] || {},
    setText = (field: "label" | "cam" | "ends", value: string) => edits.change(s, { [field]: value }, false),
    setChoice = (change: Partial<Shot>) => edits.change(s, change, true);
  return (
    <section className="panel pad kf shot-card" id={`shot-${s.id}`} data-key={`kf:${s.id}`}>
      <div className="grip" draggable data-drag={`kf:${s.id}`} title="Drag to move" aria-label="Drag to move">
        ⋮⋮
      </div>
      <CardX kind="kf" id={s.id} onDelete={edits.remove && (() => edits.remove?.(s))} />
      <ShotPicture shot={s} n={n} edits={edits} />
      <div className="shot-body">
        <div className="shot-top">
          <span className="shot-n">{pad(n)}</span>
          <span className="num">{fmtT(start)}</span>
          <input
            className="inp shot-name"
            value={s.label || ""}
            onChange={e => setText("label", e.target.value)}
            aria-label={`Shot ${n} name`}
          />
          <span className="num shot-who">{who(p, s)}</span>
          <div className="shot-how">
            <TierSelect shot={s} n={n} edits={edits} />
            <SecondsField shot={s} n={n} edits={edits} />
            <span className="num">
              {s.tier === "still" ? "No video" : plan.model ? `${money(plan.cost)} · ${plan.model}` : ""}
            </span>
          </div>
        </div>
        <StoryNote film={p} shot={s} n={n} edits={edits} />
        <ActionField shot={s} n={n} edits={edits} />
        <VoField shot={s} n={n} edits={edits} />
        <div className="shot-more">
          <label className="f">
            Camera
            <input
              className="inp"
              value={s.cam || ""}
              onChange={e => setText("cam", e.target.value)}
              aria-label={`Shot ${n} camera`}
            />
          </label>
          <label className="f">
            Setting
            <select
              className="inp"
              value={s.loc || ""}
              onChange={e => setChoice({ loc: e.target.value })}
              aria-label={`Shot ${n} setting`}
            >
              <option value="">No setting</option>
              {realSettings(p).map(l => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="f">
            Ends with
            <input
              className="inp"
              value={s.ends || ""}
              onChange={e => setText("ends", e.target.value)}
              placeholder={endsAuto(p, s, i)}
              aria-label={`Shot ${n} ends`}
            />
          </label>
        </div>
      </div>
    </section>
  );
}

// Every shot as a card, with + between them. The Walkthrough passes its own edits, which wait for its Save; FILM_EDITS
// saves as you type.
export function ShotList({ film: p, edits = FILM_EDITS }: { film: Film; edits?: ShotEdits }) {
  let start = 0;
  return (
    <div className="walk-shots">
      <AddHere after="" edits={edits} />
      {p.shots.map((s, i) => {
        const at = start;
        start += +s.dur || 0;
        return (
          <Fragment key={s.id}>
            <ShotCard film={p} shot={s} i={i} start={at} edits={edits} />
            <AddHere after={String(s.id)} edits={edits} />
          </Fragment>
        );
      })}
    </div>
  );
}
