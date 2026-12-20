// Analytics: how posted films perform, led by retention (how much of each video people watch), which is
// what decides whether the platforms keep showing it. Stats come from Buffer about once a day per post.
import { Fragment, useState, type PointerEvent, type ReactNode } from "react";
import { money, toast } from "../util.js";
import { render } from "../store.js";
import { get, post } from "../api.js";
import { NAMES, fileUrl, day, compact, pct } from "./shared.js";
import { useStore } from "../react/useFilm.js";
import { openFilm } from "./films.js";

type Metrics = Record<string, number | null | undefined>;
interface PlatformStats {
  url?: string | null;
  metrics?: Metrics | null;
  history?: { d: string; m: Metrics }[];
}
interface PostedFilm {
  projectId: string;
  postId: string;
  title: string;
  thumb?: string | null;
  at: string;
  cost: number;
  seconds?: number;
  hook?: string;
  song?: string;
  shots?: number;
  platforms: Record<string, PlatformStats>;
}
interface Data {
  posts: PostedFilm[];
  lastFetch?: string | null;
  updated?: number;
}
type Row = PostedFilm & { s: ReturnType<typeof stats> };

const A: { data: Data | null; range: string; sort: string; busy: boolean } = {
  data: null,
  range: "30",
  sort: "date",
  busy: false,
};
const SERIES: Record<string, string> = { tiktok: "var(--s1)", instagram: "var(--s2)", youtube: "var(--s3)" }; // fixed per platform, never by rank
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dash = (v: number | null | undefined, show: (n: number) => string) => (v == null ? "—" : show(v));

export async function open() {
  try {
    A.data = await get("/api/analytics");
  } catch (e) {
    toast(message(e), { error: true });
    A.data = { posts: [] };
  }
  render();
}

// ---------- numbers per post ----------
const viewsOf = (m?: Metrics | null) => (m ? (m.views ?? m.reach ?? m.impressions ?? null) : null);
const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, b) => a + (b || 0), 0);
function stats(x: PostedFilm) {
  const plats = Object.entries(x.platforms).map(([k, p]) => ({
    k,
    url: p.url,
    m: p.metrics || null,
    history: p.history,
  }));
  const withData = plats.flatMap(p => (p.m ? [{ ...p, m: p.m }] : []));
  const views = withData.length ? sum(withData.map(p => viewsOf(p.m))) : null;
  // % watched: average watch time over the video's length, weighted by each platform's views.
  const timed = withData.filter(p => p.m.averageTimeWatched != null && viewsOf(p.m));
  const watched =
    timed.length && x.seconds
      ? sum(timed.map(p => ((p.m.averageTimeWatched as number) / (x.seconds as number)) * 100 * (viewsOf(p.m) || 0))) /
        sum(timed.map(p => viewsOf(p.m)))
      : null;
  const eng = withData.length
    ? sum(withData.map(p => sum([p.m.reactions, p.m.comments, p.m.shares, p.m.saves])))
    : null;
  const pick = (key: string) => (withData.some(p => p.m[key] != null) ? sum(withData.map(p => p.m[key])) : null);
  return {
    plats,
    views,
    watched,
    engagement: views ? ((eng || 0) / views) * 100 : null,
    shares: pick("shares"),
    saves: pick("saves"),
    comments: pick("comments"),
    follows: pick("follows"),
    costPerK: views ? (x.cost / views) * 1000 : null,
    hasData: withData.length > 0,
  };
}

const inRange = (x: PostedFilm) => A.range === "all" || (Date.now() - Date.parse(x.at)) / 864e5 <= Number(A.range);

function Tile({ label, value, note, lead }: { label: string; value: string; note?: string; lead?: boolean }) {
  return (
    <div className={`tile ${lead ? "lead" : ""}`}>
      <small>{label}</small>
      <b>{value}</b>
      {note && <span className="note">{note}</span>}
    </div>
  );
}

// The headline: retention first, then reach, response and what it cost.
function Tiles({ rows }: { rows: Row[] }) {
  const live = rows.filter(r => r.s.hasData),
    views = sum(live.map(r => r.s.views));
  const w = live.filter(r => r.s.watched != null);
  const watched = w.length
    ? sum(w.map(r => (r.s.watched as number) * (r.s.views || 0))) / sum(w.map(r => r.s.views))
    : null;
  const eng =
    live.length && views ? (sum(live.map(r => ((r.s.engagement || 0) * (r.s.views || 0)) / 100)) / views) * 100 : null;
  const follows = live.some(r => r.s.follows != null) ? sum(live.map(r => r.s.follows)) : null;
  const spend = sum(rows.map(r => r.cost));
  return (
    <>
      <div className="tiles">
        <Tile
          label="Average % watched"
          value={pct(watched)}
          note="share of each video people watch; what drives reach"
          lead
        />
        <Tile
          label="Views"
          value={compact(live.length ? views : null)}
          note={`${rows.length} film${rows.length === 1 ? "" : "s"} posted`}
        />
        <Tile
          label="Engagement"
          value={dash(eng, n => `${n.toFixed(1)}%`)}
          note="likes, comments, shares and saves per view"
        />
        <Tile label="Followers gained" value={compact(follows)} note="from posts (Instagram reports this)" />
        <Tile label="Spent making them" value={money(spend)} />
        <Tile label="Cost per 1,000 views" value={views ? money((spend / views) * 1000) : "—"} />
      </div>
      {rows.length > 0 && !live.length && (
        <p className="note">No stats yet for these posts: they arrive about a day after posting.</p>
      )}
    </>
  );
}

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v)),
    m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

// Cumulative views per platform on each day: each post's latest snapshot on or before that day.
function chartSeries(rows: Row[]) {
  const byPlat: Record<string, Record<string, [string, number][]>> = {};
  for (const r of rows)
    for (const p of r.s.plats)
      for (const h of p.history || []) {
        const v = viewsOf(h.m);
        if (v == null) continue;
        ((byPlat[p.k] ||= {})[r.postId] ||= []).push([h.d, v]);
      }
  const daysSet = new Set<string>();
  Object.values(byPlat).forEach(posts => Object.values(posts).forEach(hs => hs.forEach(([d]) => daysSet.add(d))));
  const days = [...daysSet].sort();
  const series = Object.keys(NAMES)
    .filter(k => byPlat[k])
    .map(k => ({
      k,
      pts: days.map(dd =>
        sum(
          Object.values(byPlat[k]).map(hs => {
            let v = 0;
            for (const [d, x] of hs) if (d <= dd) v = x;
            return v;
          }),
        ),
      ),
    }));
  return { days, series };
}

// Hover: crosshair snaps to the nearest day and lists each platform's value.
function ChartTip({
  at,
  width,
  date,
  rows,
}: {
  at: number;
  width: number;
  date: string;
  rows: { k: string; v: number }[];
}) {
  // Kept inside the chart, which takes the tip's own width.
  const place = (el: HTMLDivElement | null) => {
    if (el) el.style.left = `${Math.min(width - el.offsetWidth, Math.max(0, at + 12))}px`;
  };
  return (
    <div className="c-tip" ref={place}>
      <b>{day(date + "T12:00:00")}</b>
      {rows.map(s => (
        <span key={s.k}>
          <i style={{ background: SERIES[s.k] }}></i>
          {NAMES[s.k]} <b>{compact(s.v)}</b>
        </span>
      ))}
    </div>
  );
}

// Total views over time, one line per platform, from the daily snapshots.
function Chart({ rows }: { rows: Row[] }) {
  const [hover, setHover] = useState<{ i: number; width: number } | null>(null);
  const { days, series } = chartSeries(rows);
  if (days.length < 2)
    return (
      <section className="panel pad chart-box">
        <h3>Views over time</h3>
        <p className="note">The chart starts once there are two days of stats.</p>
      </section>
    );
  // Drawn at the size it will be shown, so text stays legible: phone width or the desktop column.
  const phone = matchMedia("(max-width: 820px)").matches;
  const W = phone ? 340 : 900,
    H = phone ? 200 : 260,
    L = 40,
    R = phone ? 70 : 80,
    T = 12,
    B = 26;
  const nice = niceMax(Math.max(1, ...series.flatMap(s => s.pts)));
  const x = (i: number) => L + (W - L - R) * (i / (days.length - 1)),
    y = (v: number) => T + (H - T - B) * (1 - v / nice);
  // End labels sit at each line's last value, nudged apart so close finishes don't overlap.
  const ends = series.map(s => ({ k: s.k, y: y(s.pts[s.pts.length - 1]) + 4 })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 15);
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect(),
      vx = ((e.clientX - box.left) / box.width) * W,
      n = days.length;
    setHover({ i: Math.max(0, Math.min(n - 1, Math.round(((vx - L) / (W - L - R)) * (n - 1)))), width: box.width });
  };
  const crossX = hover ? x(hover.i) : 0;
  return (
    <section className="panel pad chart-box">
      <div className="chart-head">
        <h3>Views over time</h3>
        <div className="legend">
          {series.map(s => (
            <span key={s.k}>
              <i style={{ background: SERIES[s.k] }}></i>
              {NAMES[s.k]}
            </span>
          ))}
        </div>
      </div>
      <div className="chart">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Total views over time by platform"
          onPointerMove={move}
          onPointerLeave={() => setHover(null)}
        >
          {[0, nice / 2, nice].map(t => (
            <Fragment key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="c-grid" />
              <text x={L - 6} y={y(t) + 4} className="c-axis" textAnchor="end">
                {compact(t)}
              </text>
            </Fragment>
          ))}
          {[0, days.length - 1].map(i => (
            <text key={i} x={x(i)} y={H - 6} className="c-axis" textAnchor={i ? "end" : "start"}>
              {day(days[i] + "T12:00:00")}
            </text>
          ))}
          {series.map(s => (
            <polyline
              key={s.k}
              points={s.pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}
              fill="none"
              stroke={SERIES[s.k]}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {ends.map(e => (
            <text key={e.k} x={W - R + 6} y={e.y} className="c-label">
              {NAMES[e.k]}
            </text>
          ))}
          <line
            className="c-cross"
            x1={crossX}
            x2={crossX}
            y1={T}
            y2={H - B}
            visibility={hover ? "visible" : "hidden"}
          />
        </svg>
        {hover && (
          <ChartTip
            at={(crossX / W) * hover.width}
            width={hover.width}
            date={days[hover.i]}
            rows={series.map(s => ({ k: s.k, v: s.pts[hover.i] }))}
          />
        )}
      </div>
    </section>
  );
}

const COLS: [string, string, (r: Row) => number | string | null | undefined][] = [
  ["date", "Posted", r => r.at],
  ["watched", "% watched", r => r.s.watched],
  ["views", "Views", r => r.s.views],
  ["engagement", "Engagement", r => r.s.engagement],
  ["shares", "Shares", r => r.s.shares],
  ["saves", "Saves", r => r.s.saves],
  ["length", "Length", r => r.seconds],
  ["cost", "Cost", r => r.cost],
  ["costPerK", "Per 1k views", r => r.s.costPerK],
];

function FilmRow({ row: r }: { row: Row }) {
  return (
    <tr>
      <td className="stats-film" data-label="Film">
        <button className="stats-open" onClick={() => openFilm(r.projectId)} title="Open in Create">
          {r.thumb && <img src={fileUrl(r.projectId, r.thumb)} alt="" loading="lazy" />}
          <span>
            <b>{r.title}</b>
            {r.hook && <small>“{r.hook}”</small>}
          </span>
        </button>
        <small className="stats-plats">
          {r.s.plats.map((p, i) => (
            <Fragment key={p.k}>
              {i > 0 && " · "}
              {p.url ? (
                <a href={p.url} target="_blank" rel="noopener">
                  {NAMES[p.k]}
                </a>
              ) : (
                NAMES[p.k]
              )}{" "}
              {compact(viewsOf(p.m))}
            </Fragment>
          ))}
        </small>
      </td>
      <td data-label="Posted">{day(r.at)}</td>
      <td data-label="% watched" className="num lead">
        {pct(r.s.watched)}
      </td>
      <td data-label="Views" className="num">
        {compact(r.s.views)}
      </td>
      <td data-label="Engagement" className="num">
        {dash(r.s.engagement, n => n.toFixed(1) + "%")}
      </td>
      <td data-label="Shares" className="num">
        {compact(r.s.shares)}
      </td>
      <td data-label="Saves" className="num">
        {compact(r.s.saves)}
      </td>
      <td data-label="Length" className="num">
        {r.seconds ? Math.round(r.seconds) + "s" : "—"}
      </td>
      <td data-label="Cost" className="num">
        {money(r.cost)}
      </td>
      <td data-label="Per 1k views" className="num">
        {dash(r.s.costPerK, money)}
      </td>
    </tr>
  );
}

function Table({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p className="note">No films posted in this range.</p>;
  const col = COLS.find(c => c[0] === A.sort) || COLS[0];
  const sorted = rows.slice().sort((a, b) => {
    const va = col[2](a),
      vb = col[2](b);
    return va == null ? 1 : vb == null ? -1 : va < vb ? 1 : va > vb ? -1 : 0;
  });
  return (
    <div className="tablewrap">
      <table className="stats-table">
        <thead>
          <tr>
            <th>Film</th>
            {COLS.map(([k, n]) => (
              <th key={k}>
                <button
                  className="th-sort"
                  aria-sort={A.sort === k ? "descending" : "none"}
                  onClick={() => {
                    A.sort = k;
                    render();
                  }}
                >
                  {n}
                  {A.sort === k ? " ↓" : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map(r => (
            <FilmRow key={r.postId} row={r} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// What's working: the better half of films against the rest, on the things each film was tagged with.
const NEED = 6;
function Working({ all }: { all: Row[] }) {
  const rated = all.filter(r => r.s.watched != null || r.s.views != null);
  if (rated.length < NEED) return <WorkingWaiting count={rated.length} />;
  const by = rated.every(r => r.s.watched != null) ? "watched" : "views";
  const s = rated.slice().sort((a, b) => (b.s[by] || 0) - (a.s[by] || 0)),
    half = Math.floor(s.length / 2);
  const top = s.slice(0, half),
    rest = s.slice(s.length - half);
  const avg = (xs: Row[], f: (r: Row) => number | null | undefined) => {
    const v = xs.map(f).filter((n): n is number => n != null);
    return v.length ? sum(v) / v.length : null;
  };
  const words = (r: Row) => (r.hook ? r.hook.trim().split(/\s+/).length : null),
    hour = (r: Row) => new Date(r.at).getHours();
  const fmtH = (h: number | null) =>
    h == null ? "—" : new Date(2000, 0, 1, Math.round(h)).toLocaleTimeString([], { hour: "numeric" });
  const line = (label: string, f: (r: Row) => number | null | undefined, show: (v: number | null) => ReactNode) => (
    <tr key={label}>
      <td>{label}</td>
      <td className="num">{show(avg(top, f))}</td>
      <td className="num">{show(avg(rest, f))}</td>
    </tr>
  );
  const songs: Record<string, number[]> = {};
  for (const r of rated) if (r.song) (songs[r.song] ||= []).push(r.s[by] || 0);
  const songRows = Object.entries(songs)
    .filter(([, v]) => v.length >= 2)
    .map(([n, v]) => [n, sum(v) / v.length, v.length] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  return (
    <section className="panel pad stack">
      <h3>What's working</h3>
      <p className="note">
        Your top half by {by === "watched" ? "% watched" : "views"} against your bottom half ({half} films each).
      </p>
      <div className="tablewrap">
        <table className="stats-table small">
          <thead>
            <tr>
              <th></th>
              <th>Top half</th>
              <th>Bottom half</th>
            </tr>
          </thead>
          <tbody>
            {line("% watched", r => r.s.watched, pct)}
            {line("Views", r => r.s.views, compact)}
            {line(
              "Length",
              r => r.seconds,
              v => dash(v, n => Math.round(n) + "s"),
            )}
            {line("Words in the first line", words, v => dash(v, n => n.toFixed(1)))}
            {line(
              "Shots",
              r => r.shots,
              v => dash(v, n => String(Math.round(n))),
            )}
            {line("Posted around", hour, fmtH)}
          </tbody>
        </table>
      </div>
      {songRows.length > 0 && <SongList rows={songRows} by={by} />}
    </section>
  );
}

function WorkingWaiting({ count }: { count: number }) {
  return (
    <section className="panel pad">
      <h3>What's working</h3>
      <p className="note">
        Compares your best and worst films on length, hook, song and posting time once {NEED} posted films have stats (
        {count} so far).
      </p>
    </section>
  );
}

function SongList({ rows, by }: { rows: (readonly [string, number, number])[]; by: string }) {
  return (
    <div>
      <div className="f">Songs used more than once</div>
      <ul className="plist">
        {rows.map(([n, v, c]) => (
          <li key={n}>
            {n}{" "}
            <span className="note">
              {by === "watched" ? pct(v) + " watched" : compact(v) + " views"} on average, {c} films
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const RANGES = [
  ["7", "7 days"],
  ["30", "30 days"],
  ["all", "All time"],
];
const CHECKED: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

async function refresh() {
  A.busy = true;
  render();
  try {
    A.data = await post("/api/analytics/refresh");
    const n = A.data?.updated;
    toast(
      n
        ? `Updated stats for ${n} post${n === 1 ? "" : "s"}.`
        : "No new stats yet. They arrive about a day after posting.",
    );
  } catch (e) {
    toast(message(e), { error: true });
  }
  A.busy = false;
  render();
}

function Head() {
  const d = A.data;
  return (
    <div className="head">
      <div>
        <h1>Analytics</h1>
        <p>
          How each film performs. Stats arrive about a day after posting and update daily.
          {d?.lastFetch && ` Last checked ${new Date(d.lastFetch).toLocaleString([], CHECKED)}.`}
        </p>
      </div>
      <div className="actions">
        <PostsControls />
      </div>
    </div>
  );
}

function PostsControls() {
  return (
    <>
      <div className="seg" role="radiogroup" aria-label="Time range">
        {RANGES.map(([k, n]) => (
          <button
            key={k}
            className={A.range === k ? "on" : ""}
            role="radio"
            aria-checked={A.range === k}
            onClick={() => {
              A.range = k;
              render();
            }}
          >
            {n}
          </button>
        ))}
      </div>
      <button className="btn" onClick={refresh} disabled={A.busy}>
        {A.busy ? (
          <>
            <span className="spin"></span> Checking…
          </>
        ) : (
          "Check for new stats"
        )}
      </button>
    </>
  );
}

export function Page() {
  useStore();
  const d = A.data;
  if (!d)
    return (
      <>
        <Head />
        <p className="note">
          <span className="spin"></span> Loading…
        </p>
      </>
    );
  if (!d.posts.length)
    return (
      <>
        <Head />
        <div className="panel pad">
          <p className="note">Nothing posted yet. Films show up here once they're posted from the Post step.</p>
        </div>
      </>
    );
  const rows = d.posts.filter(inRange).map(x => ({ ...x, s: stats(x) }));
  return (
    <>
      <Head />
      <Tiles rows={rows} />
      <Chart rows={rows} />
      <Table rows={rows} />
      <Working all={d.posts.map(x => ({ ...x, s: stats(x) }))} />
    </>
  );
}
