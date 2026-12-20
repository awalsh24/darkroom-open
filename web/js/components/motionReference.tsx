// "Act it out": the Animate side panel's one entry point for a motion reference, above the motion
// prompt field. Three ways in (webcam, phone, an existing file); once attached, a trim and a Remove. No reference:
// no controls here beyond the one "Act it out" button — the model picker and quality tiers work exactly as before.
import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { Shot } from "../../../shared/types.js";
import { act, assetUrl, P, projectPost, state } from "../store.js";
import { get } from "../api.js";
import { money, readFile, toast } from "../util.js";
import { NumberField } from "../react/fields.js";
import { useStore } from "../react/useFilm.js";
import { Action } from "../ui/Action.js";

const MAX_SECONDS = 10;

function setReference(id: Shot["id"], video: string, source: "laptop" | "upload") {
  return act(`ref:${id}`, () => projectPost(`/shots/${id}/reference`, { video, source }));
}

// ---------- webcam recording ----------
// A live, mirrored self-view, a 3-2-1 count-in so the subject can get into position, then a hard 10s cap (same ceiling
// as every other entry point). Stopping early is always available; there's nothing to scrub here, just Record.
function Recorder({ shot: s, onDone, onCancel }: { shot: Shot; onDone: () => void; onCancel: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<"starting" | "count" | "recording" | "sending" | "error">("starting");
  const [count, setCount] = useState(3);
  const [error, setError] = useState("");
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recRef = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({ video: true, audio: false })
      .then(stream => {
        if (cancelled) return stream.getTracks().forEach(t => t.stop());
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        setPhase("count");
      })
      .catch(() => setError("Darkroom couldn't reach your webcam. Check the browser's camera permission."));
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach(t => t.stop());
    };
  }, []);

  useEffect(() => {
    if (phase !== "count") return;
    if (count <= 0) return void setPhase("recording");
    const t = setTimeout(() => setCount(c => c - 1), 800);
    return () => clearTimeout(t);
  }, [phase, count]);

  useEffect(() => {
    if (phase !== "recording" || !streamRef.current) return;
    const rec = new MediaRecorder(streamRef.current, { mimeType: "video/webm" });
    chunksRef.current = [];
    rec.ondataavailable = e => e.data.size && chunksRef.current.push(e.data);
    rec.onstop = async () => {
      setPhase("sending");
      const blob = new Blob(chunksRef.current, { type: "video/webm" });
      const video = await new Promise<string>(res => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(blob);
      });
      const r = await setReference(s.id, video, "laptop");
      if (r) onDone();
      else setError("That take didn't send. Try again.");
    };
    recRef.current = rec;
    rec.start();
    const cap = setTimeout(() => rec.state === "recording" && rec.stop(), MAX_SECONDS * 1000);
    return () => {
      clearTimeout(cap);
      if (rec.state === "recording") rec.stop();
    };
  }, [phase]);

  const stopNow = () => {
    if (recRef.current && recRef.current.state === "recording") recRef.current.stop();
  };

  if (error)
    return (
      <div className="ref-error">
        <p className="note bad">{error}</p>
        <button type="button" className="linkbtn" onClick={onCancel}>
          Back
        </button>
      </div>
    );
  return (
    <div className="ref-recorder">
      <video ref={videoRef} autoPlay playsInline muted className="ref-preview" style={{ transform: "scaleX(-1)" }} />
      {phase === "count" && <div className="ref-count">{count || "Go"}</div>}
      {phase === "recording" && (
        <button type="button" className="btn primary" onClick={stopNow}>
          ● Stop (up to {MAX_SECONDS}s)
        </button>
      )}
      {phase === "sending" && <p className="note">Sending…</p>}
    </div>
  );
}

// ---------- the "Act it out" entry point (no reference yet) ----------
export function ActItOut({ shot: s }: { shot: Shot }) {
  const [open, setOpen] = useState<"menu" | "record" | "phone" | null>(null);
  const [link, setLink] = useState<{ url: string } | null>(null);
  const busy = useStore().busy.has(`ref:${s.id}`);

  async function useFile(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("video/")) return toast("That isn't a video.");
    const video = await readFile(file);
    await setReference(s.id, video, "upload");
  }

  async function usePhone() {
    setOpen("phone");
    try {
      const r = await get(`/api/projects/${P().id}/shots/${s.id}/capture-link`);
      setLink({ url: r.url });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't make a phone link.", { error: true });
      setOpen(null);
    }
  }

  if (open === "record") return <Recorder shot={s} onDone={() => setOpen(null)} onCancel={() => setOpen("menu")} />;
  if (open === "phone")
    return (
      <div className="ref-phone">
        {link ? (
          <>
            <p className="note">
              Open this on your phone (same Wi-Fi), or scan the QR code. The link works once, for an hour.
            </p>
            <div className="ref-phone-row">
              <QRCodeSVG
                value={link.url}
                size={120}
                className="ref-qr"
                title="Scan to open the capture link on your phone"
              />
              <div className="ref-phone-link">
                <input className="inp" readOnly value={link.url} onFocus={e => e.currentTarget.select()} />
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => navigator.clipboard?.writeText(link.url).then(() => toast("Link copied."))}
                >
                  Copy link
                </button>
              </div>
            </div>
          </>
        ) : (
          <p className="note">Making a link…</p>
        )}
        <button type="button" className="linkbtn" onClick={() => setOpen(null)}>
          Close
        </button>
      </div>
    );
  if (open === "menu")
    return (
      <div className="ref-menu">
        <button type="button" className="btn sm" onClick={() => setOpen("record")} disabled={busy}>
          Record
        </button>
        <button type="button" className="btn sm" onClick={usePhone} disabled={busy}>
          Use phone
        </button>
        <label className="btn sm" htmlFor={`ref-up-${s.id}`}>
          Upload video…
        </label>
        <input id={`ref-up-${s.id}`} type="file" accept="video/*" hidden onChange={e => useFile(e.target.files?.[0])} />
        <button type="button" className="linkbtn" onClick={() => setOpen(null)}>
          Cancel
        </button>
      </div>
    );
  return (
    <Action tone="raised" className="fit" onClick={() => setOpen("menu")}>
      Act it out…
    </Action>
  );
}

// ---------- the attached reference (trim, model note, Remove) ----------
function applyTrim(id: Shot["id"], trimStart: number, trimEnd: number) {
  return act(`ref:${id}`, () => projectPost(`/shots/${id}/reference/trim`, { trimStart, trimEnd }));
}
function removeReference(id: Shot["id"]) {
  return act(`ref:${id}`, () => projectPost(`/shots/${id}/reference/remove`));
}

export function ReferenceBlock({ shot: s }: { shot: Shot }) {
  const ref = s.reference;
  const busy = useStore().busy.has(`ref:${s.id}`);
  const [start, setStart] = useState(ref?.trimStart ?? 0);
  const [end, setEnd] = useState(ref?.trimEnd ?? 0);
  if (!ref) return null;
  const changed = start !== ref.trimStart || end !== ref.trimEnd;
  return (
    <div className="ref-block">
      <div className="ref-preview-row">
        {ref.poster && <img className="ref-poster" src={assetUrl(ref.poster)} alt="The motion reference" />}
        <div>
          <p className="note">
            {ref.seconds.toFixed(1)}s acted take ({ref.source}).
          </p>
          {ref.warning && <p className="note bad">{ref.warning}</p>}
        </div>
      </div>
      <div className="ref-trim">
        <label>
          Start
          <NumberField value={start} min={0} max={MAX_SECONDS} step={0.1} onCommit={v => setStart(Number(v) || 0)} />
        </label>
        <label>
          End
          <NumberField value={end} min={0} max={MAX_SECONDS} step={0.1} onCommit={v => setEnd(Number(v) || 0)} />
        </label>
        {changed && (
          <button
            type="button"
            className="btn sm"
            disabled={busy || !(end > start)}
            onClick={() => applyTrim(s.id, start, end)}
          >
            Apply trim
          </button>
        )}
      </div>
      <div className="row-btns">
        <button type="button" className="linkbtn" onClick={() => removeReference(s.id)} disabled={busy}>
          Remove
        </button>
      </div>
    </div>
  );
}

// The line shown next to "What happens in this clip" once a reference is attached: which model this clip will use,
// and the Darkroom rule for writing the prompt around a reference (prompts/guide.md carries the full version).
export function ReferenceModelNote({ shot: s }: { shot: Shot }) {
  if (!s.reference) return null;
  const plan = state.project?.meta?.clipPlans?.[s.id];
  return (
    <p className="note">
      Motion reference attached: this clip uses {plan?.model || "the motion model"}
      {plan ? <> · {money(plan.cost)}</> : null}. Describe the look and setting in the prompt below, not the moves — the
      reference supplies those.
    </p>
  );
}
