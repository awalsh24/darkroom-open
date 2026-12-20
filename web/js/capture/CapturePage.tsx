// The phone's capture page ("Act it out"): opened from the QR code Darkroom shows on the Mac. One big
// Record button, a spinner while it sends, and a plain "Attached" line. It can only post a take to the one shot
// its link names (a scoped, one-hour, one-use token: server/services/capture.ts) — never the rest of the film.
import { useEffect, useState } from "react";
import { get, post } from "../api.js";
import { readFile } from "../util.js";
import { Spin } from "../react/fields.js";

type Status = "loading" | "ready" | "uploading" | "done" | "error";

export function CapturePage({ token }: { token: string }) {
  const [status, setStatus] = useState<Status>("loading");
  const [scope, setScope] = useState<{ film: string; shot: string } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    get(`/api/capture/${token}`)
      .then((s: { film: string; shot: string }) => {
        setScope(s);
        setStatus("ready");
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : "This link has expired or was already used.");
        setStatus("error");
      });
  }, [token]);

  async function onFile(file: File | undefined) {
    if (!file || !scope) return;
    if (!file.type.startsWith("video/")) return setError("That isn't a video.");
    setStatus("uploading");
    try {
      const video = await readFile(file);
      await post(`/api/projects/${scope.film}/shots/${scope.shot}/reference`, { video, source: "phone", token });
      setStatus("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send that take. Open the QR code again.");
      setStatus("error");
    }
  }

  return (
    <div className="capture-page">
      {status === "loading" && <p className="note">Loading…</p>}
      {status === "error" && <p className="note bad">{error}</p>}
      {status === "ready" && (
        <label className="btn primary lg" htmlFor="capture-file">
          Record
          <input
            id="capture-file"
            type="file"
            accept="video/*"
            capture="user"
            onChange={e => onFile(e.target.files?.[0])}
            hidden
          />
        </label>
      )}
      {status === "uploading" && (
        <p className="note">
          <Spin /> Sending…
        </p>
      )}
      {status === "done" && scope && <p className="capture-done">Attached to shot {scope.shot}</p>}
    </div>
  );
}
