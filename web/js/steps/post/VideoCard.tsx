// The final video: what's waiting in the ready-to-post folder (CapCut's export location), or a file added by hand.
import { useEffect } from "react";
import { BUILD, get } from "../../api.js";
import { act, assetUrl, P, projectPost, reload, render, state } from "../../store.js";
import { useFilm, useStore } from "../../react/useFilm.js";
import { toast } from "../../util.js";
import { stepKey } from "/shared/steps.js";

interface ReadyFile {
  name: string;
  bytes: number;
  at: string;
  writing?: boolean;
}
interface Ready {
  folder: string;
  files?: ReadyFile[];
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1
    ? "just now"
    : m < 60
      ? `${m} min ago`
      : m < 1440
        ? `${Math.round(m / 60)} h ago`
        : new Date(iso).toLocaleDateString();
};

async function loadReady() {
  state.readyLoading = true;
  try {
    const r = await get("/api/ready-to-post");
    const same = JSON.stringify(r) === JSON.stringify(state.ready);
    state.ready = r;
    if (!same) render();
  } catch {
    /* the server may be restarting */
  }
  state.readyLoading = false;
}
// While the Post step is open, notice new exports as they land.
setInterval(() => {
  const p = P();
  if (p && !document.hidden && stepKey(p.ui.step) === "post" && !state.view) loadReady();
}, 4000);

async function takeReady(name: string) {
  const r = await act("ready", () => projectPost("/final/from-ready", { name }));
  if (r) {
    toast("Video added from the ready-to-post folder.");
    await loadReady();
  }
}

function ReadyRow({ file: x, main, replaces }: { file: ReadyFile; main?: boolean; replaces: boolean }) {
  const busy = useStore().busy.has("ready");
  return (
    <div className={`ready-row ${main ? "main" : ""}`}>
      <span>
        <b>{x.name}</b>{" "}
        <span className="note">
          {(x.bytes / 1e6).toFixed(1)} MB · {ago(x.at)}
        </span>
      </span>
      {x.writing ? (
        <span className="note">
          <span className="spin"></span> Still being written…
        </span>
      ) : (
        <button className={`btn sm ${main ? "primary" : "ghost"}`} disabled={busy} onClick={() => takeReady(x.name)}>
          {replaces ? "Use this instead" : "Use it"}
        </button>
      )}
    </div>
  );
}

function ReadyBox({ hasFinal }: { hasFinal: boolean }) {
  const r = useStore().ready as Ready | undefined;
  useEffect(() => {
    if (!state.ready && !state.readyLoading) loadReady();
  }, [r]);
  if (!r) return null;
  const files = r.files || [];
  if (!files.length)
    return hasFinal ? null : (
      <p className="note">
        Ready-to-post folder: <code>{r.folder}</code>. Nothing waiting yet; this updates on its own.
      </p>
    );
  const [newest, ...rest] = files;
  return (
    <div className="ready">
      <ReadyRow file={newest} main replaces={hasFinal} />
      {rest.length > 0 && (
        <details>
          <summary className="note">{rest.length} older in the folder</summary>
          {rest.map(x => (
            <ReadyRow key={x.name} file={x} replaces={hasFinal} />
          ))}
        </details>
      )}
    </div>
  );
}

// The finished video can be hundreds of MB, so it goes as a raw upload with progress.
export function uploadFinal(file?: File) {
  if (!file || !/^video\/(mp4|quicktime)$/.test(file.type)) return toast("Drop an MP4 or MOV video.", { error: true });
  const xhr = new XMLHttpRequest();
  state.uploadPct = 0;
  render();
  xhr.upload.onprogress = e => {
    if (e.lengthComputable) {
      state.uploadPct = Math.round((e.loaded / e.total) * 100);
      render();
    }
  };
  xhr.onload = async () => {
    state.uploadPct = null;
    let j: { error?: string } = {};
    try {
      j = JSON.parse(xhr.responseText);
    } catch {}
    if (xhr.status >= 200 && xhr.status < 300) {
      await reload();
      toast("Video added.");
    } else toast(j.error || `Couldn't add the video (${xhr.status}).`, { error: true });
    render();
  };
  xhr.onerror = () => {
    state.uploadPct = null;
    toast("Couldn't reach the Darkroom server.", { error: true });
    render();
  };
  xhr.open("POST", `/api/projects/${encodeURIComponent(P().id)}/final`);
  xhr.setRequestHeader("Content-Type", file.type);
  xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
  xhr.setRequestHeader("X-Darkroom-Build", BUILD);
  xhr.send(file);
}

export function VideoCard() {
  const f = useFilm().final,
    pct = useStore().uploadPct as number | null | undefined;
  return (
    <section className="panel pad stack" data-drop="final">
      <h3>Final video</h3>
      <ReadyBox hasFinal={!!f} />
      {pct != null ? (
        <div className="empty-opts tall">
          <span>
            <span className="spin"></span> Adding the video… {pct}%
          </span>
        </div>
      ) : f ? (
        <>
          <video src={assetUrl(f.file)} controls playsInline preload="metadata" className="final-video"></video>
          <div className="row-btns">
            <span className="note">
              {f.name} · {(f.bytes / 1e6).toFixed(1)} MB
            </span>
            <label className="btn sm ghost" htmlFor="final-up">
              Replace with a file…
            </label>
          </div>
        </>
      ) : (
        <label className="empty-opts drop-hint tall" htmlFor="final-up">
          <span>
            <b>Export from Edit</b>
            <br />
            or drop an MP4 here (or put one in the ready-to-post folder)
          </span>
        </label>
      )}
      <input
        type="file"
        id="final-up"
        accept="video/mp4,video/quicktime"
        hidden
        onChange={e => uploadFinal(e.target.files?.[0])}
      />
    </section>
  );
}
