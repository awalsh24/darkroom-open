// Making: how the films get made, from what Darkroom recorded. Plain tables and one bar each; no scores and
// no judgments. Test mode shows its own rows, real Darkroom its own.
import type { ReactNode } from "react";
import { toast, money } from "../util.js";
import { render } from "../store.js";
import { get } from "../api.js";
import { useStore } from "../react/useFilm.js";

interface Stats {
  approval: {
    provider: string;
    model: string;
    tier: string | null;
    kind: string;
    made: number;
    approved: number;
    rate: number | null;
  }[];
  takes: { kind: string; shots: number; takesPerShot: number | null }[];
  costPerApprovedSecond: number | null;
  costPerSurvivingSecond: number | null;
  sources: { source: string; n: number }[];
  rejectReasons: { kind: string; reason: string; n: number }[];
  rewrite: { by: string; edited: number; withResult: number; rate: number | null }[];
  timePerStep: { step: string; seconds: number; views: number }[];
  signals: {
    rageClicks: { session: string; step: string | null; label: string; at: string; clicks: number }[];
    deadClicks: { step: string | null; label: string; count: number }[];
    backTracks: { shot: string; from: string; to: string; at: string }[];
    firstAction: { step: string; n: number; avgSeconds: number }[];
    paths: { from: string; to: string; count: number }[];
  };
}

const M: { data: Stats | null; films: { id: string; title: string }[]; film: string; days: string } = {
  data: null,
  films: [],
  film: "",
  days: "30",
};
const RANGES = [
  ["7", "7 days"],
  ["30", "30 days"],
  ["", "All time"],
];

export async function openMaking() {
  try {
    if (!M.films.length) M.films = (await get("/api/films")).films;
    const q = new URLSearchParams();
    if (M.film) q.set("film", M.film);
    if (M.days) q.set("days", M.days);
    M.data = await get(`/api/making?${q}`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
  }
  render();
}

const pct = (r: number | null) => (r == null ? "—" : `${Math.round(r * 100)}%`);
const secs = (s: number) => (s >= 90 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`);
const when = (iso: string) => new Date(iso).toLocaleString();

function Bar({ share }: { share: number | null }) {
  return (
    <span className="mk-bar" aria-hidden="true">
      <i style={{ transform: `scaleX(${share ?? 0})` }} />
    </span>
  );
}

function Section(p: { title: string; note?: string; empty: boolean; head: string[]; children: ReactNode }) {
  return (
    <section className="panel pad mk-section">
      <h2>{p.title}</h2>
      {p.note && <p className="note">{p.note}</p>}
      {p.empty ? (
        <p className="note">Nothing recorded yet in this range.</p>
      ) : (
        <div className="tablewrap">
          <table className="stats-table">
            <thead>
              <tr>
                {p.head.map(h => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>{p.children}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Making() {
  useStore();
  const d = M.data;
  const change = (patch: Partial<Pick<typeof M, "film" | "days">>) => {
    Object.assign(M, patch);
    void openMaking();
  };
  return (
    <>
      <div className="head">
        <div>
          <h1>Making</h1>
          <p>How the films get made, from what Darkroom recorded.</p>
        </div>
        <div className="actions mk-controls">
          <select aria-label="Film" value={M.film} onChange={e => change({ film: e.target.value })}>
            <option value="">All films</option>
            {M.films.map(f => (
              <option key={f.id} value={f.id}>
                {f.title}
              </option>
            ))}
          </select>
          <div className="seg" role="radiogroup" aria-label="Making time range">
            {RANGES.map(([k, n]) => (
              <button
                key={k}
                className={M.days === k ? "on" : ""}
                role="radio"
                aria-checked={M.days === k}
                onClick={() => change({ days: k })}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>
      {d ? (
        <Tables d={d} />
      ) : (
        <p className="note">
          <span className="spin"></span> Loading…
        </p>
      )}
    </>
  );
}

function Tables({ d }: { d: Stats }) {
  const s = d.signals;
  const total = d.sources.reduce((a, r) => a + r.n, 0);
  const cps = d.costPerApprovedSecond == null ? "—" : money(d.costPerApprovedSecond);
  const cpsCut = d.costPerSurvivingSecond == null ? "—" : money(d.costPerSurvivingSecond);
  return (
    <>
      <Section
        title="Approval rate"
        note="Pictures and clips Darkroom made, by model, tier and kind. Uploads and Gemini-app pictures are not counted."
        empty={!d.approval.length}
        head={["Model", "Tier", "Kind", "Made", "Approved", "Rate"]}
      >
        {d.approval.map(r => (
          <tr key={`${r.model}/${r.tier}/${r.kind}`}>
            <td>{r.model}</td>
            <td>{r.tier ?? "—"}</td>
            <td>{r.kind}</td>
            <td className="num">{r.made}</td>
            <td className="num">{r.approved}</td>
            <td className="num">
              <Bar share={r.rate} />
              {pct(r.rate)}
            </td>
          </tr>
        ))}
      </Section>
      <Section
        title="Takes and cost"
        note={`Cost per approved second of clip: ${cps} (all clip spend over approved seconds). Cost per second that survived the cut: ${cpsCut} (clips still in the latest render, over the exported film's length).`}
        empty={!d.takes.length}
        head={["Kind", "Approved shots", "Takes per approved shot"]}
      >
        {d.takes.map(r => (
          <tr key={r.kind}>
            <td>{r.kind}</td>
            <td className="num">{r.shots}</td>
            <td className="num">{r.takesPerShot == null ? "—" : r.takesPerShot.toFixed(1)}</td>
          </tr>
        ))}
      </Section>
      <Section
        title="Rewrite rate"
        note="Items whose prompt changed after their first result, over items with a result."
        empty={!d.rewrite.some(r => r.withResult)}
        head={["Changed by", "Items rewritten", "Items with a result", "Rate"]}
      >
        {d.rewrite.map(r => (
          <tr key={r.by}>
            <td>{r.by === "human" ? "You" : "A new plan"}</td>
            <td className="num">{r.edited}</td>
            <td className="num">{r.withResult}</td>
            <td className="num">
              <Bar share={r.rate} />
              {pct(r.rate)}
            </td>
          </tr>
        ))}
      </Section>
      <Section title="Top reject reasons" empty={!d.rejectReasons.length} head={["Kind", "Reason", "Rejected"]}>
        {d.rejectReasons.map(r => (
          <tr key={`${r.kind}/${r.reason}`}>
            <td>{r.kind}</td>
            <td>{r.reason}</td>
            <td className="num">{r.n}</td>
          </tr>
        ))}
      </Section>
      <Section title="Where pictures come from" empty={!d.sources.length} head={["Source", "Results", "Share"]}>
        {d.sources.map(r => (
          <tr key={r.source}>
            <td>{r.source}</td>
            <td className="num">{r.n}</td>
            <td className="num">
              <Bar share={total ? r.n / total : null} />
              {pct(total ? r.n / total : null)}
            </td>
          </tr>
        ))}
      </Section>
      <Section
        title="Time per step"
        note="Time with the tab showing, and the average seconds from opening a step to the first thing done on it."
        empty={!d.timePerStep.length}
        head={["Step", "Time", "Views", "Seconds to first action"]}
      >
        {d.timePerStep.map(r => (
          <tr key={r.step}>
            <td>{r.step}</td>
            <td className="num">{secs(r.seconds)}</td>
            <td className="num">{r.views}</td>
            <td className="num">{s.firstAction.find(f => f.step === r.step)?.avgSeconds ?? "—"}</td>
          </tr>
        ))}
      </Section>
      <Section
        title="Back-tracks"
        note="Going back to an earlier step for the same shot (for example Animate to Frames)."
        empty={!s.backTracks.length}
        head={["When", "Shot", "From", "To"]}
      >
        {s.backTracks.map(r => (
          <tr key={`${r.at}/${r.shot}`}>
            <td>{when(r.at)}</td>
            <td>{r.shot}</td>
            <td>{r.from}</td>
            <td>{r.to}</td>
          </tr>
        ))}
      </Section>
      <Section
        title="Rage clicks"
        note="Three or more clicks on one button within a second."
        empty={!s.rageClicks.length}
        head={["When", "Step", "Button", "Clicks"]}
      >
        {s.rageClicks.map(r => (
          <tr key={`${r.session}/${r.at}/${r.label}`}>
            <td>{when(r.at)}</td>
            <td>{r.step ?? "—"}</td>
            <td>{r.label}</td>
            <td className="num">{r.clicks}</td>
          </tr>
        ))}
      </Section>
      <Section
        title="Clicks with no recorded effect"
        note="No event and no record within two seconds. Some buttons only change the film, so this is a list to look at, not a verdict."
        empty={!s.deadClicks.length}
        head={["Step", "Button", "Clicks"]}
      >
        {s.deadClicks.map(r => (
          <tr key={`${r.step}/${r.label}`}>
            <td>{r.step ?? "—"}</td>
            <td>{r.label}</td>
            <td className="num">{r.count}</td>
          </tr>
        ))}
      </Section>
      <Section title="Common paths" note="Step-to-step moves." empty={!s.paths.length} head={["From", "To", "Times"]}>
        {s.paths.map(r => (
          <tr key={`${r.from}/${r.to}`}>
            <td>{r.from}</td>
            <td>{r.to}</td>
            <td className="num">{r.count}</td>
          </tr>
        ))}
      </Section>
    </>
  );
}
