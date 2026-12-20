// Story, top: one box that takes the story: typed, pasted, or a dropped PDF or text file.
import { useState, type ClipboardEvent } from "react";
import { toast, readFile, fmtT } from "../util.js";
import { openWalkthrough } from "../workspace/WalkthroughOverlay.js";
import { act, edit, projectPost, setFilmField } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { picturesMade } from "/shared/plan-fields.js";
import type { Film } from "../../../shared/types.js";

export const title = "Idea";
export const done = (p: Film) => !!(p.script || "").trim() && p.shots.length > 0;

const blank = (p: Film) =>
  !(p.style || "").trim() && !p.character.sheet && !(p.cast || []).some(c => c.sheet) && !picturesMade(p);

function CopyLook({ film: p }: { film: Film }) {
  const films = useStore().projects.filter(x => x.id !== p.id);
  const [from, setFrom] = useState(films[0]?.id || "");
  if (!blank(p) || !films.length) return null;
  const copy = async () => {
    if (!from) return;
    const r = await act("carry", () => projectPost("/copy-look", { from }));
    if (r) toast("Look and character copied.");
  };
  return (
    <div className="advice copy-look">
      <b>This film starts blank.</b> For a sequel or a series, copy the look and character from another film:{" "}
      <select
        className="inp"
        id="copyFrom"
        aria-label="Film to copy from"
        value={from}
        onChange={e => setFrom(e.target.value)}
      >
        {films.map(f => (
          <option key={f.id} value={f.id}>
            {f.title}
          </option>
        ))}
      </select>{" "}
      <button className="btn sm ghost" onClick={copy}>
        Copy the look and character
      </button>
    </div>
  );
}

// A new film starts blank. It can take the look and character from a chosen film, and one click undoes that.
function Carried({ film: p }: { film: Film }) {
  const { projects } = useStore();
  if (!p.carriedFrom) return <CopyLook film={p} />;
  const src = projects.find(x => x.id === p.carriedFrom);
  const drop = async () => {
    const r = await act("carry", () => projectPost("/drop-carried"));
    if (r) toast("Character and style removed. Set them up on the Characters and Locations steps.");
  };
  return (
    <div className="advice">
      <b>Same character and style as {src ? src.title : "your last film"}.</b> The character sheet, extra views and
      style bible came with this film.{" "}
      <button className="btn sm ghost" onClick={drop}>
        Start without them
      </button>
    </div>
  );
}

// A PDF goes to the server (it reads the text and describes the reference images); a text file fills the script.
export async function loadSource(f?: File) {
  if (!f) return;
  if (/\.pdf$/i.test(f.name) || f.type === "application/pdf") {
    const pdf = await readFile(f);
    const r = await act("source", () => projectPost("/source", { pdf }));
    if (r) toast("PDF read. Its text is the script; its reference images were described into it.");
  } else if (/\.(txt|md|text)$/i.test(f.name) || f.type.startsWith("text/")) {
    const text = await readFile(f, "text");
    edit(
      p => {
        p.script = text;
      },
      { rerender: true },
    );
    toast("Script loaded.");
  } else toast("Drop a PDF or a text file (.txt, .md).", { error: true });
}

// A file pasted into the box loads like a dropped one; pasted text just goes in.
function pastedFile(e: ClipboardEvent<HTMLTextAreaElement>) {
  const f = [...(e.clipboardData?.files || [])][0];
  if (!f) return;
  e.preventDefault();
  loadSource(f);
}

function Attach({ film: p }: { film: Film }) {
  const reading = useStore().busy.has("source");
  if (reading)
    return (
      <span className="composer-attach">
        <span className="spin"></span> Reading the PDF…
      </span>
    );
  return (
    <label
      className="btn sm ghost composer-attach"
      htmlFor="sourceFile"
      title={
        p.hasSource
          ? "Its pictures are used as references when prompts are written. Choose another PDF to replace it."
          : "A PDF's text becomes the story; any pictures in it become references."
      }
    >
      {p.hasSource ? "PDF attached · Replace" : "+ Attach a PDF or text file"}
      <input
        type="file"
        id="sourceFile"
        accept=".txt,.md,.pdf"
        hidden
        onChange={e => {
          const f = e.target.files?.[0];
          e.target.value = "";
          loadSource(f);
        }}
      />
    </label>
  );
}

// Once Claude has turned the story into shots: how many, how long, and the way to them.
function ShotsLine({ film: p }: { film: Film }) {
  if (!p.shots.length) return null;
  const secs = p.shots.reduce((a, s) => a + (+s.dur || 0), 0),
    n = p.shots.length;
  return (
    <p className="composer-shots">
      <span>
        {n} shot{n === 1 ? "" : "s"} · {fmtT(secs)}
      </span>
      <button className="tool-btn" onClick={openWalkthrough}>
        Open the Walkthrough →
      </button>
    </p>
  );
}

export function Page() {
  const p = useFilm();
  const script = p.script || "";
  return (
    <section className="composer-wrap" aria-label="Story">
      <header className="composer-head">
        <h1 className="composer-title">Darkroom Studio</h1>
        <p className="composer-tagline">From an idea to a film.</p>
      </header>
      <div className="composer" data-drop="source">
        <textarea
          className="script-box composer-box"
          aria-label="Story"
          value={script}
          onChange={e => setFilmField("script", e.target.value)}
          onPaste={pastedFile}
          placeholder="Write your story, paste a script or voiceover, or drop in a PDF."
        />
        <div className="composer-bar">
          <Attach film={p} />
        </div>
      </div>
      <ShotsLine film={p} />
      <Carried film={p} />
    </section>
  );
}
