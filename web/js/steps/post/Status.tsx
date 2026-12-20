// How a post is going: one line per platform, updating on its own until each is up or failed.
import { act, P, projectPost, reload, render } from "../../store.js";
import { useStore } from "../../react/useFilm.js";
import type { Post } from "../../../../shared/types.js";
import { NAMES, WORD, chipFor } from "./shared.js";

// A real key (not null), so Dismiss/Stop waiting can show busy immediately like Retry already does - previously
// nothing disabled it or said it was doing anything, which is how a second click happened.
export const forget = (id: string) => act(`forget:${id}`, () => projectPost(`/publish/${id}/forget`));
export const retry = (id: string, platform: string) =>
  act(`retry:${platform}`, () => projectPost(`/publish/${id}/retry`, { platform }));

// A failed platform can be sent again on its own; the others are left as they are.
function Retry({ post: x, platform }: { post: Post; platform: string }) {
  const busy = useStore().busy.has(`retry:${platform}`);
  return (
    <button className="btn sm" onClick={() => retry(x.id, platform)} disabled={busy}>
      {busy ? "Sending again…" : `Retry ${NAMES[platform]}`}
    </button>
  );
}
const scheduled = (x: Post) => `Scheduled for ${new Date(String(x.scheduleAt)).toLocaleString()}`;

function PlatformList({ post: x, fallback }: { post: Post; fallback?: string }) {
  return (
    <ul className="plist">
      {x.platforms.map(k => {
        const r = x.results[k];
        return (
          <li key={k}>
            <span className={`chip ${chipFor(r?.state)}`}>
              {NAMES[k]}: {WORD[r?.state] || r?.state || fallback}
            </span>{" "}
            {r?.url && (
              <a href={r.url} target="_blank" rel="noopener">
                Open
              </a>
            )}
            {r?.error && (
              <>
                {" "}
                <span className="note bad">
                  {r.error}
                  {r.autoRetried ? " (Darkroom already tried once more by itself.)" : ""}
                </span>
              </>
            )}
            {r?.state === "failed" && (
              <>
                {" "}
                <Retry post={x} platform={k} />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const STAGE: Record<string, string> = {
  preparing: "Preparing a clean copy to post…",
  uploading: "Uploading the video…",
  sending: "Sending to each platform…",
};

export function StatusHead({ post: x }: { post: Post }) {
  if (x.status === "posting")
    return (
      <>
        <span className="spin"></span> {STAGE[x.stage || ""] || "Posting"}
      </>
    );
  if (x.status === "failed") return <>✕ Didn't post</>;
  if (x.status === "done") return <>✓ Posted everywhere</>;
  if (x.status === "partial") return <>Posted, with problems</>;
  if (x.status === "scheduled") return <>{scheduled(x)}</>;
  return <>Status unknown: check each app</>;
}

// Where the Post button was.
export function PostStatus({ post: x }: { post: Post }) {
  const busy = useStore().busy.has(`forget:${x.id}`);
  return (
    <div className="post-status" role="status" aria-live="polite">
      <b>
        <StatusHead post={x} />
      </b>
      <PlatformList post={x} fallback="Waiting" />
      {x.status === "posting" && (
        <p className="note">TikTok and Instagram take a few minutes to process. This updates on its own.</p>
      )}
      {x.status === "failed" && (
        <>
          {x.error && <p className="note bad">{x.error}</p>}
          <button className="btn sm" onClick={() => forget(x.id)} disabled={busy}>
            {busy ? "Dismissing…" : "Dismiss and try again"}
          </button>
        </>
      )}
    </div>
  );
}

const HEADS: Record<string, string> = {
  posting: "Posting",
  failed: "Didn't post",
  done: "Posted",
  partial: "Posted, with problems",
};

export function CurrentPost({ post: x }: { post: Post }) {
  const busy = useStore().busy.has(`forget:${x.id}`);
  return (
    <section className="panel pad stack">
      <div className="row-between">
        <h3>{x.status === "scheduled" ? scheduled(x) : HEADS[x.status] || "Status unknown"}</h3>
        {x.status === "posting" && (
          <button className="btn sm ghost" onClick={() => forget(x.id)} disabled={busy}>
            {busy ? "Stopping…" : "Stop waiting"}
          </button>
        )}
      </div>
      {x.status === "unknown" && <p className="note">Check each app to see whether it went up.</p>}
      <PlatformList post={x} />
    </section>
  );
}

// While the video is still uploading (or being handed to Buffer), just re-read the project every 2 seconds so the
// status moves on at once; after that, ask Buffer every 10 seconds.
let lastAsk = 0;
setInterval(async () => {
  const p = P();
  if (!p || document.hidden) return;
  const live = (p.posts || []).filter(y => y.status === "posting");
  if (live.some(y => y.stage)) {
    await reload();
    render();
    return;
  }
  if (!live.length || Date.now() - lastAsk < 10000) return;
  lastAsk = Date.now();
  for (const x of live) await act(null, () => projectPost(`/publish/${x.id}/refresh`), { quiet: true });
}, 2000);
