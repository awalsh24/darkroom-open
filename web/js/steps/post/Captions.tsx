// The captions, where and when it goes, and the Post button.
import { useRef } from "react";
import { act, projectPost, render, state } from "../../store.js";
import { useFilm, useStore } from "../../react/useFilm.js";
import { toast } from "../../util.js";
import type { Captions as CaptionText, Film } from "../../../../shared/types.js";
import { NAMES, caps, chosen, currentOf, setCaptions, whenOf, whyNotPost } from "./shared.js";
import { PostStatus } from "./Status.js";

const LIMITS: Record<string, number> = { tiktok: 2200, instagram: 2200, youtubeTitle: 100, youtubeDescription: 5000 };

function Field({ k, label, rows, placeholder }: { k: string; label: string; rows: number; placeholder: string }) {
  const v = String(caps()[k] || ""),
    max = LIMITS[k];
  const change = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setCaptions({ [k]: e.target.value });
  return (
    <label className="f">
      {label}{" "}
      <span className="note count">
        {v.length} / {max}
      </span>
      {rows === 1 ? (
        <input className="inp" value={v} onChange={change} placeholder={placeholder} maxLength={max} />
      ) : (
        <textarea className="inp" rows={rows} value={v} onChange={change} placeholder={placeholder} />
      )}
    </label>
  );
}

async function writeCaptions() {
  const r = await act("captions", () => projectPost("/captions/draft"));
  if (r) toast("Captions written. Edit anything you like.");
}

async function sendPost(bar: HTMLElement | null) {
  state.confirm = null;
  const c = caps(),
    schedule = c.when === "schedule" && c.scheduleLocal;
  const r = await act("publish", () =>
    projectPost("/publish", {
      platforms: chosen(),
      scheduleAt: schedule ? new Date(String(c.scheduleLocal)).toISOString() : null,
    }),
  );
  if (r) {
    state.postDialogOpen = true;
    render();
    toast(schedule ? "Uploading, then scheduling." : "Uploading. Each platform then takes a minute or two.");
    bar?.scrollIntoView({ block: "center" });
  }
}

// Redrawn as you type, so it never waits on a stale reason.
function PostBar({ film: p, captions: c, setUp }: { film: Film; captions: CaptionText; setUp: boolean }) {
  const { busy } = useStore(),
    cur = currentOf(p);
  // Once this video has been sent, the button's place shows how each platform is doing, live.
  if (cur) return <PostStatus post={cur} />;
  if (busy.has("publish"))
    return (
      <div className="post-status" role="status">
        <b>
          <span className="spin"></span> Starting…
        </b>
      </div>
    );
  const why = whyNotPost(p, c, setUp);
  const names = chosen(c)
    .map(k => NAMES[k])
    .join(", ")
    .replace(/, ([^,]*)$/, " and $1");
  return (
    <>
      <button
        className="btn primary"
        disabled={!!why}
        onClick={() => {
          state.confirm = "post";
          render();
        }}
      >
        {whenOf(c) === "schedule" ? "Schedule for" : "Post to"} {names}
      </button>
      {why && <span className="note bad">{why}</span>}
    </>
  );
}

function ConfirmPost({ captions: c, bar }: { captions: CaptionText; bar: React.RefObject<HTMLDivElement | null> }) {
  const schedule = whenOf(c) === "schedule";
  return (
    <div className="confirm" role="alert">
      <span>
        {schedule ? "Schedule" : "Post"} this video publicly to{" "}
        <b>
          {chosen(c)
            .map(k => NAMES[k])
            .join(", ")}
        </b>
        {schedule && c.scheduleLocal && (
          <>
            {" "}
            for <b>{new Date(String(c.scheduleLocal)).toLocaleString()}</b>
          </>
        )}
        ? Once it's up, delete it from each app if you change your mind.
      </span>
      <button className="btn primary sm" onClick={() => sendPost(bar.current)}>
        {schedule ? "Schedule it" : "Post it"}
      </button>
      <button
        className="btn sm"
        onClick={() => {
          state.confirm = null;
          render();
        }}
      >
        Cancel
      </button>
    </div>
  );
}

function Where({ captions: c }: { captions: CaptionText }) {
  const on = chosen(c);
  const pick = (k: string, checked: boolean) => {
    const next = new Set(on);
    if (checked) next.add(k);
    else next.delete(k);
    setCaptions({ platforms: Object.keys(NAMES).filter(x => next.has(x)) });
  };
  return (
    <>
      <h3>Where</h3>
      <div className="chips">
        {Object.entries(NAMES).map(([k, n]) => (
          <label className="check" key={k}>
            <input type="checkbox" checked={on.includes(k)} onChange={e => pick(k, e.target.checked)} /> {n}
          </label>
        ))}
      </div>
      {on.length > 0 && (
        <label className="check">
          <input
            type="checkbox"
            checked={c.aiLabel !== false}
            onChange={e => setCaptions({ aiLabel: e.target.checked })}
          />{" "}
          Label it AI-generated{" "}
          <span className="note">
            TikTok asks creators to label AI content; also set on Instagram and YouTube where Buffer supports it
          </span>
        </label>
      )}
    </>
  );
}

function When({ captions: c }: { captions: CaptionText }) {
  const when = whenOf(c);
  return (
    <>
      <h3>When</h3>
      <div className="seg" role="radiogroup" aria-label="When to post">
        {[
          ["now", "Now"],
          ["schedule", "Schedule"],
        ].map(([k, n]) => (
          <button
            key={k}
            className={when === k ? "on" : ""}
            role="radio"
            aria-checked={when === k}
            onClick={() => setCaptions({ when: k })}
          >
            {n}
          </button>
        ))}
      </div>
      {when === "schedule" && (
        <input
          className="inp fit"
          type="datetime-local"
          value={String(c.scheduleLocal || "")}
          onChange={e => setCaptions({ scheduleLocal: e.target.value })}
          aria-label="Post at"
        />
      )}
    </>
  );
}

export function Captions({ setUp }: { setUp: boolean }) {
  const p = useFilm(),
    { busy, confirm } = useStore(),
    c = caps(),
    on = chosen(c),
    writing = busy.has("captions"),
    bar = useRef<HTMLDivElement>(null);
  return (
    <section className="panel pad stack">
      <div className="row-between">
        <h3>Captions</h3>
        <button className="btn sm" onClick={writeCaptions} disabled={writing}>
          {writing ? (
            <>
              <span className="spin"></span> Writing…
            </>
          ) : (
            "Write captions with Gemini"
          )}
        </button>
      </div>
      {on.includes("tiktok") && (
        <Field k="tiktok" label="TikTok caption" rows={3} placeholder="One or two lines, then hashtags" />
      )}
      {on.includes("instagram") && (
        <>
          <Field k="instagram" label="Instagram caption" rows={3} placeholder="One to three lines, then hashtags" />
          {on.includes("tiktok") && (
            <button className="btn sm ghost fit" onClick={() => setCaptions({ instagram: c.tiktok || "" })}>
              Use the TikTok caption here too
            </button>
          )}
        </>
      )}
      {on.includes("youtube") && (
        <>
          <Field k="youtubeTitle" label="YouTube title" rows={1} placeholder="Under 70 characters reads best" />
          <Field
            k="youtubeDescription"
            label="YouTube description"
            rows={3}
            placeholder="A few sentences about the film"
          />
        </>
      )}
      <label className="f">
        Song <span className="note">the track the film uses, so Analytics can compare songs</span>
        <input
          className="inp"
          value={c.song || ""}
          onChange={e => setCaptions({ song: e.target.value })}
          placeholder="e.g. Artist – Track"
        />
      </label>
      <Where captions={c} />
      <When captions={c} />
      <div className="actionbar static" ref={bar}>
        <PostBar film={p} captions={c} setUp={setUp} />
      </div>
      {confirm === "post" && <ConfirmPost captions={c} bar={bar} />}
    </section>
  );
}
