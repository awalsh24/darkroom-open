// Schedule: one week at a time, every day with what went out or is booked, so empty days are obvious.
import { useState } from "react";
import { toast } from "../util.js";
import { render } from "../store.js";
import { get } from "../api.js";
import { NAMES, fileUrl, time } from "./shared.js";
import { useStore } from "../react/useFilm.js";

interface ScheduledPost {
  projectId: string;
  title: string;
  when: string;
  thumb?: string | null;
  platforms: string[];
  results: Record<string, { state?: string; url?: string }>;
}

let posts: ScheduledPost[] | null = null;

export async function open() {
  try {
    posts = (await get("/api/schedule")).posts;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
    posts = [];
  }
  render();
}

const monday = (offset: number) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
  return d;
};
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const WORD: Record<string, string> = {
  working: "Posting…",
  done: "Posted",
  failed: "Failed",
  scheduled: "Scheduled",
};
const CHIP: Record<string, string> = { done: "ok", failed: "bad", scheduled: "review" };
const SHORT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };

function PlatformChip({ platform, result: r }: { platform: string; result?: ScheduledPost["results"][string] }) {
  if (r?.url)
    return (
      <a className="chip ok" href={r.url} target="_blank" rel="noopener">
        {NAMES[platform]} ↗
      </a>
    );
  return (
    <span className={`chip ${CHIP[r?.state || ""] || "busy"}`}>
      {NAMES[platform]}: {WORD[r?.state || ""] || r?.state}
    </span>
  );
}

function Post({ post: x }: { post: ScheduledPost }) {
  return (
    <div className="wpost">
      {x.thumb && <img src={fileUrl(x.projectId, x.thumb)} alt="" loading="lazy" />}
      <div>
        <b>{x.title}</b>
        <small>{time(x.when)}</small>
        <div className="wchips">
          {x.platforms.map(k => (
            <PlatformChip key={k} platform={k} result={x.results[k]} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Day({ day: d, today, posts: xs }: { day: Date; today: Date; posts: ScheduledPost[] }) {
  const past = d < today,
    isToday = sameDay(d, today);
  return (
    <section className={`wday ${isToday ? "today" : ""} ${xs.length ? "" : past ? "missed" : "open"}`}>
      <h3>
        {d.toLocaleDateString([], { weekday: "short" })} <span>{d.getDate()}</span>
        {isToday && (
          <>
            {" "}
            <small>Today</small>
          </>
        )}
      </h3>
      {xs.length ? (
        xs.map((x, i) => <Post key={`${x.projectId}-${i}`} post={x} />)
      ) : (
        <p className="note">{past ? "Nothing posted" : "Open"}</p>
      )}
    </section>
  );
}

export function Page() {
  useStore();
  const [week, setWeek] = useState(0);
  const start = monday(week),
    days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      return d;
    });
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const on = (d: Date) => (posts || []).filter(x => sameDay(new Date(x.when), d));
  const filled = days.filter(d => on(d).length).length;
  const label = `${days[0].toLocaleDateString([], SHORT)} – ${days[6].toLocaleDateString([], SHORT)}`;
  return (
    <>
      <div className="head">
        <div>
          <h1>Schedule</h1>
          <p>
            {week === 0 ? "This week" : label}: <b>{filled} of 7</b> days have a post.
          </p>
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={() => setWeek(week - 1)} aria-label="Previous week">
            ← Earlier
          </button>
          {week !== 0 && (
            <button className="btn ghost" onClick={() => setWeek(0)}>
              This week
            </button>
          )}
          <button className="btn ghost" onClick={() => setWeek(week + 1)} aria-label="Next week">
            Later →
          </button>
        </div>
      </div>
      {!posts ? (
        <p className="note">
          <span className="spin"></span> Loading…
        </p>
      ) : (
        <div className="week">
          {days.map(d => (
            <Day key={d.getTime()} day={d} today={today} posts={on(d)} />
          ))}
        </div>
      )}
    </>
  );
}
