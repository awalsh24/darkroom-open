// Step 7: post the finished video (exported from Edit, or dropped in) to TikTok, Instagram and YouTube in one go.
// Posting goes through Buffer's API, whose apps already hold each platform's approval.
import { useFilm, useStore } from "../react/useFilm.js";
import type { Film } from "../../../shared/types.js";
import { AccountList, Setup } from "./post/Accounts.js";
import { Captions } from "./post/Captions.js";
import { CurrentPost } from "./post/Status.js";
import { VideoCard } from "./post/VideoCard.js";
import { currentOf } from "./post/shared.js";
import { startNewFilm } from "../newfilm.js";

export { uploadFinal } from "./post/VideoCard.js";
export const title = "Post";
export const key = "post";
export const done = (p: Film) => (p.posts || []).some(x => x.status === "done");

export function Page() {
  const p = useFilm(),
    ready = !!useStore().health?.posting,
    x = currentOf(p),
    out = !!x && ["done", "partial", "scheduled"].includes(x.status);
  // Once this video is out, the page leads with where it went and the way on to the next film.
  return (
    <>
      <div className="head">
        <div>
          <h1>Post</h1>
          <p>
            {out
              ? "This film is out. Its links are below; Analytics picks up its stats in about a day."
              : "Export from Edit, or drop in a video. Check the captions, and post it everywhere at once."}
          </p>
        </div>
        {out && (
          <div className="actions">
            <button className="btn primary" onClick={startNewFilm}>
              Start a new film
            </button>
          </div>
        )}
      </div>
      {x ? <CurrentPost post={x} /> : ready ? <AccountList /> : <Setup />}
      <div className="post-grid">
        <VideoCard />
        <Captions setUp={ready} />
      </div>
    </>
  );
}
