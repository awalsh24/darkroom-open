// The last step with publishing off (App.tsx): render the cut with the existing exporter, to projects/<name>/exports/,
// and offer it as a download. With publishing on, this step doesn't show; Post takes its place instead.
import { useState } from "react";
import type { Film } from "../../../shared/types.js";
import { projectPost, reload } from "../store.js";
import { toast } from "../util.js";

export const key = "export";
export const title = "Export";
export const done = (p: Film) => !!p.lastExport;

interface Animatic {
  url: string;
  seconds: number;
  clips: number;
  frames: number;
  blank: number;
  song: boolean;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Page() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Animatic | null>(null);

  async function render() {
    setBusy(true);
    setResult(null);
    try {
      // The CapCut folder (every shot, whole, ready to cut there) and the one-file rough cut, side by side.
      await projectPost("/export");
      await reload();
    } catch (e) {
      toast(message(e), { error: true });
      return setBusy(false);
    }
    try {
      setResult(await projectPost("/animatic"));
    } catch (e) {
      toast(message(e), { error: true });
    }
    setBusy(false);
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Export</h1>
          <p>Every shot's approved clip, or its key frame held still, in cut order, over the song.</p>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={render} disabled={busy}>
            {busy ? (
              <>
                <span className="spin"></span> Rendering…
              </>
            ) : (
              "Render the cut"
            )}
          </button>
        </div>
      </div>
      {result && (
        <div className="panel pad stack">
          <p>
            {result.seconds}s · {result.clips} clip{result.clips === 1 ? "" : "s"}, {result.frames} still
            {result.frames === 1 ? "" : "s"}
            {result.blank ? `, ${result.blank} not made yet` : ""}
            {result.song ? ", with the song" : ""}.
          </p>
          <a className="btn primary" href={result.url} download>
            Download the video
          </a>
        </div>
      )}
      <div className="panel pad">
        <p className="note">
          Also written to <code>projects/&lt;film&gt;/exports/</code>: every shot as its own file, with a shot list,
          ready to drag into CapCut if you'd rather cut it there.
        </p>
      </div>
    </>
  );
}
