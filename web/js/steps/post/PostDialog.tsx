// The Post dialog (papercut): clicking "Post it" opens this over the page — one circle per platform, spinning
// while it sends, green once done, red with the reason and a Retry if it fails. It reads the same post the inline
// status already tracks, so it keeps updating itself; closing it (✕, Esc, or a click outside) doesn't stop the post,
// and a later post reopens it fresh.
import { useEffect } from "react";
import { render, state } from "../../store.js";
import { useFilm, useStore } from "../../react/useFilm.js";
import type { Post } from "../../../../shared/types.js";
import { NAMES, currentOf } from "./shared.js";
import { StatusHead, forget, retry } from "./Status.js";

function close() {
  state.postDialogOpen = false;
  render();
}

function Circle({ post: x, platform }: { post: Post; platform: string }) {
  const r = x.results[platform],
    done = r?.state === "done" || r?.state === "scheduled",
    failed = r?.state === "failed";
  return (
    <li className="pd-row">
      <span className={`pd-circle ${done ? "ok" : failed ? "bad" : "busy"}`}>
        {done ? "✓" : failed ? "✕" : <span className="spin"></span>}
      </span>
      <span className="pd-name">{NAMES[platform]}</span>
      {failed && (
        <span className="pd-fail">
          <span className="note bad">{r?.error || "Didn't post."}</span>
          <button className="btn sm" onClick={() => retry(x.id, platform)}>
            Retry
          </button>
        </span>
      )}
    </li>
  );
}

export function PostDialog() {
  const p = useFilm(),
    open = useStore().postDialogOpen as boolean,
    x = open ? currentOf(p) : null;
  useEffect(() => {
    if (!x) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [!!x]);
  if (!x) return null;
  return (
    <div className="dr-confirm-scrim" onClick={close}>
      <div className="pd" role="dialog" aria-modal="true" aria-labelledby="pd-title" onClick={e => e.stopPropagation()}>
        <header className="cs-head">
          <h2 id="pd-title">
            <StatusHead post={x} />
          </h2>
          <button className="fs-close" onClick={close} aria-label="Close">
            ✕
          </button>
        </header>
        <ul className="pd-list">
          {x.platforms.map(k => (
            <Circle key={k} post={x} platform={k} />
          ))}
        </ul>
        {x.status === "posting" && (
          <button className="btn sm ghost" onClick={() => forget(x.id)}>
            Stop waiting
          </button>
        )}
      </div>
    </div>
  );
}
