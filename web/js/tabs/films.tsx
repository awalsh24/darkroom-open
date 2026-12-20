// Films: Home's landing page, every film as a card. Clicking one opens it in the Studio at the step it was left
// on; its ⋯ menu renames it or opens it.
import { useEffect, useRef, useState } from "react";
import { money, toast } from "../util.js";
import { state, render } from "../store.js";
import { get, post } from "../api.js";
import { RenameBox } from "../components/CardHead.js";
import { openStudio } from "../navigate.js";
import { fileUrl, day } from "./shared.js";
import { startNewFilm } from "../newfilm.js";
import { useStore } from "../react/useFilm.js";

interface FilmCard {
  id: string;
  title: string;
  format: string;
  thumb?: string | null;
  spent: number;
  updatedAt: string;
  postedAt?: string;
  scheduledAt?: string;
  step: number;
  stepName: string;
  clips: number;
  clipsApproved: number;
  framesApproved: number;
  shots: number;
}

let list: FilmCard[] | null = null;

export async function open() {
  try {
    list = (await get("/api/films")).films;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
    list = [];
  }
  render();
}

export const openFilm = (id: string) => openStudio(id);

function Status({ film: f }: { film: FilmCard }) {
  if (f.postedAt) return <span className="chip ok">✓ Posted {day(f.postedAt)}</span>;
  if (f.scheduledAt) return <span className="chip review">Scheduled {day(f.scheduledAt)}</span>;
  const progress =
    f.step >= 5 && f.clips
      ? `${f.clipsApproved}/${f.clips} clips`
      : f.step >= 4
        ? `${f.framesApproved}/${f.shots} frames`
        : `${f.shots} shots`;
  return (
    <span className="chip">
      {f.stepName} · {progress}
    </span>
  );
}

// Renames any film, open or not. The open film and the film picker take the new name at once.
async function renameFilm(id: string, title: string) {
  try {
    await post(`/api/projects/${id}/rename`, { title });
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), { error: true });
    return;
  }
  list = (list || []).map(f => (f.id === id ? { ...f, title } : f));
  const picked = state.projects.find(x => x.id === id);
  if (picked) picked.title = title;
  if (state.project?.id === id) state.project.title = title;
  render();
}

// The card's ⋯ menu, shown on hover or keyboard focus. Esc or a click elsewhere closes it.
function CardMenu({ film: f }: { film: FilmCard }) {
  const [open, setOpen] = useState(false),
    box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const rename = () => {
    setOpen(false);
    state.renaming = `film:${f.id}`;
    render();
  };
  return (
    // Clicks in the menu never reach the card (which would open the film): the menu may be gone by the time they would.
    <div className={`film-menu ${open ? "is-open" : ""}`} ref={box} onClick={e => e.stopPropagation()}>
      <button
        className="film-menu-btn"
        aria-label={`More for ${f.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open && (
        <div className="film-menu-list" role="menu">
          <button role="menuitem" onClick={() => openFilm(f.id)}>
            Open in Studio
          </button>
          <button role="menuitem" onClick={rename}>
            Rename
          </button>
        </div>
      )}
    </div>
  );
}

function CardName({ film: f }: { film: FilmCard }) {
  const { renaming } = useStore();
  if (renaming !== `film:${f.id}`) return <h3 className="ctitle">{f.title}</h3>;
  return (
    <RenameBox
      value={f.title}
      onSave={v => {
        state.renaming = null;
        if (v) renameFilm(f.id, v);
        else render();
      }}
    />
  );
}

// The whole card opens the film in the Studio, except its ⋯ menu and its name while it's being renamed.
function Card({ film: f }: { film: FilmCard }) {
  return (
    <article
      className="film-card"
      onClick={e => {
        if (!(e.target as HTMLElement).closest(".ctitle-inp")) openFilm(f.id);
      }}
    >
      <button className={`film-thumb ${f.format === "9:16" ? "v" : "h"}`} aria-label={`Open ${f.title}`}>
        {f.thumb && <img src={fileUrl(f.id, f.thumb)} alt="" loading="lazy" />}
      </button>
      <CardMenu film={f} />
      <div className="film-meta">
        <CardName film={f} />
        <Status film={f} />
        <small>
          {money(f.spent)} spent · edited {day(f.updatedAt)}
        </small>
      </div>
    </article>
  );
}

// Newest edited first, whatever order the server sent; a search narrows by title. A film with no updatedAt sorts as
// the oldest, not first: a bare string compare would put "undefined" ahead of any real date.
const sorted = (films: FilmCard[]) => [...films].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

export function Page() {
  useStore();
  const [q, setQ] = useState("");
  const shown =
    list && q.trim()
      ? sorted(list).filter(f => f.title.toLowerCase().includes(q.trim().toLowerCase()))
      : sorted(list || []);
  return (
    <>
      <div className="films-head">
        <h1>Films</h1>
        {!!list?.length && (
          <input
            className="inp films-search"
            type="search"
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="Search films…"
            aria-label="Search films"
          />
        )}
        <button className="btn primary" onClick={startNewFilm}>
          + New film
        </button>
      </div>
      {!list ? (
        <p className="note">
          <span className="spin"></span> Loading…
        </p>
      ) : !list.length ? (
        <p className="note">No films yet.</p>
      ) : !shown.length ? (
        <p className="note">No film titled "{q.trim()}".</p>
      ) : (
        <div className="film-grid">
          {shown.map(f => (
            <Card key={f.id} film={f} />
          ))}
        </div>
      )}
    </>
  );
}
