// Step 6: Edit. The editor's own cut, CapCut's way: the library on the left, the picture in the middle, the selected clip's
// settings on the right, the timeline along the bottom. Darkroom lays the shots out whole and in order the first
// time, and after that every cut is theirs. Export renders the timeline into the film's final video, ready on Post.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { sizeOf } from "/shared/format.js";
import { duration } from "/shared/edit.js";
import type { Film } from "../../../shared/types.js";
import { useFilm } from "../react/useFilm.js";
import { go } from "../navigate.js";
import { stepIndex } from "/shared/steps.js";
import { toast } from "../util.js";
import {
  S,
  emit,
  load,
  loadMoreHistory,
  resetTimeline,
  resolveConflict,
  saveOnExit,
  startPoll,
  stopPoll,
  undo,
  useEditor,
  useTime,
} from "../editor/model.js";
import { KEYS, exportFilm, exportFolder, keydown, keyup, uploadFiles } from "../editor/commands.js";
import * as pv from "../editor/preview.js";
import { Timeline, dropAt, tc } from "../editor/Timeline.js";
import { Library } from "../editor/Library.js";
import { Inspector } from "../editor/Inspector.js";
import { Button } from "../ui/Button.js";
import { Menu } from "../ui/Menu.js";
import { DELIVERY } from "../editor/voicecast.js";

export const title = "Edit";
export const key = "edit";
export const done = (p: Film) => !!p.final;

function Clock() {
  const time = useTime(),
    s = useEditor();
  return (
    <div className="ed-transport">
      <span className="ed-time">{tc(time)}</span>
      <button
        type="button"
        className="ed-play"
        onClick={pv.toggle}
        aria-label={s.playing ? "Pause (Space)" : "Play (Space)"}
        title={s.playing ? "Pause (Space)" : "Play (Space)"}
      >
        {s.playing ? "❚❚" : "▶"}
      </button>
      <span className="ed-time dim">{tc(s.t ? duration(s.t) : 0)}</span>
    </div>
  );
}

function Stage({ film }: { film: Film }) {
  const canvas = useRef<HTMLCanvasElement>(null),
    media = useRef<HTMLDivElement>(null),
    f = sizeOf(film);
  useLayoutEffect(() => {
    if (!canvas.current || !media.current) return;
    pv.mount(canvas.current, media.current, { w: f.w, h: f.h });
    return () => pv.unmount();
  }, [f.w, f.h]);
  // Redraw after any timeline change (the clock redraws itself while playing).
  const s = useEditor();
  useEffect(() => pv.refresh(), [s.t]);
  return (
    <section className="ed-stage" aria-label="Preview">
      <div className="ed-screen">
        <canvas ref={canvas} className="ed-canvas" style={{ aspectRatio: `${f.w} / ${f.h}` }} />
      </div>
      <Clock />
      <div className="ed-media" ref={media} aria-hidden="true" />
    </section>
  );
}

function SaveState() {
  const s = useEditor();
  return (
    <span className={`ed-save ${s.saveState}`} role="status">
      {s.saveState === "saving" ? "Saving…" : s.saveState === "unsaved" ? "Unsaved changes" : "All changes saved"}
    </span>
  );
}

function RenderBar() {
  const s = useEditor(),
    r = s.render;
  if (!r || (r.status !== "running" && r.status !== "done" && r.status !== "failed")) return null;
  if (r.status === "running")
    return (
      <div className="ed-render" role="status">
        <span className="spin" />
        <span>{r.message || "Exporting…"}</span>
        <span className="ed-meter wide">
          <i style={{ width: `${Math.round((r.progress || 0) * 100)}%` }} />
        </span>
        <span className="note">{Math.round((r.progress || 0) * 100)}%</span>
      </div>
    );
  if (r.status === "failed")
    return (
      <div className="ed-render failed" role="alert">
        <span>Export failed: {r.message}</span>
      </div>
    );
  return null;
}

// Claude (or another tab) wrote since this page last read the timeline: never a silent overwrite either way.
// While resolvingConflict, Reload/Keep mine's own fetch/save is still running: show that instead of the choice,
// so there's nothing to click twice and nothing for the poll to reflag out from under it.
function ConflictBanner() {
  const s = useEditor();
  if (s.resolvingConflict)
    return (
      <div className="ed-conflict" role="status">
        <span className="spin" />
        <span>Loading…</span>
      </div>
    );
  if (!s.conflict) return null;
  return (
    <div className="ed-conflict" role="alert">
      <span>{s.conflict.message}</span>
      <div className="actions">
        <Button size="sm" variant="primary" onClick={() => resolveConflict("reload")}>
          Reload
        </Button>
        <Button size="sm" onClick={() => resolveConflict("keep")}>
          Keep mine
        </Button>
      </div>
    </div>
  );
}

function timeAgo(iso: string): string {
  const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
// The last few edits, by a person and by Claude, labelled — what Undo (⌘Z) walks. "Show all" asks for more than the
// default 10 (/edit/status?limit=N).
function HistoryPanel({ onClose }: { onClose: () => void }) {
  const s = useEditor(),
    [all, setAll] = useState(false);
  useEffect(() => {
    if (all) void loadMoreHistory();
  }, [all]);
  return (
    <div className="ed-history" role="dialog" aria-label="History">
      <b>History</b>
      {s.history.map(h => (
        <div className="ed-history-row" key={h.id}>
          <span className="label" title={h.label}>
            {h.label}
          </span>
          <span className="by">
            {h.by === "claude" ? "Claude" : "You"} · {timeAgo(h.at)}
          </span>
        </div>
      ))}
      {!s.history.length && <span className="note">Nothing yet.</span>}
      {!all && s.history.length >= 10 && (
        <div className="ed-history-more">
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            Show all
          </Button>
        </div>
      )}
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}

// The Voiceover model and delivery: moved here from the Voices tab, since a take is still made with
// whatever S.voiceModel/S.voiceStability are, just not shown as controls next to every line.
function VoiceSettings({ onClose }: { onClose: () => void }) {
  useEditor();
  return (
    <div className="ed-keys" role="dialog" aria-label="Voice settings">
      <b>Voice settings</b>
      <label className="f">
        Model
        <select
          className="inp"
          value={S.voiceModel}
          onChange={e => {
            S.voiceModel = e.target.value;
            emit();
          }}
        >
          {S.models.map(m => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label className="f">
        Delivery
        <select
          className="inp"
          value={S.voiceStability}
          onChange={e => {
            S.voiceStability = Number(e.target.value);
            emit();
          }}
        >
          {DELIVERY.map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <div className="ed-keys" role="dialog" aria-label="Shortcuts">
      <b>Shortcuts</b>
      <table>
        <tbody>
          {KEYS.map(([k, d]) => (
            <tr key={k}>
              <td>
                <kbd>{k}</kbd>
              </td>
              <td>{d}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}

function Bar({ film }: { film: Film }) {
  const s = useEditor(),
    [keys, setKeys] = useState(false),
    [hist, setHist] = useState(false),
    [voiceSettings, setVoiceSettings] = useState(false),
    running = s.render?.status === "running",
    empty = !s.t || !s.t.items.length;
  const startOver = async () => {
    await resetTimeline();
    toast("Laid out again from the shots.", { undo });
  };
  return (
    <div className="ed-bar">
      <div className="ed-title">
        <h1>Edit</h1>
        <SaveState />
      </div>
      <div className="ed-actions">
        <Button
          variant="ghost"
          onClick={() => {
            setHist(!hist);
            setKeys(false);
          }}
          aria-expanded={hist}
          title="The last few edits, yours and Claude's — what Undo (⌘Z) walks"
        >
          History
        </Button>
        <Menu
          label="More"
          items={[
            {
              label: "Shortcuts",
              onSelect: () => {
                setKeys(true);
                setHist(false);
              },
            },
            {
              label: "Voice settings",
              onSelect: () => setVoiceSettings(true),
              hint: "The model and delivery a voiceover take is made with",
            },
            {
              label: "Start over from the shots",
              onSelect: startOver,
              hint: "Lay the shots out again, whole and in order. ⌘Z brings this edit back.",
            },
            {
              label: "CapCut folder",
              onSelect: exportFolder,
              hint: "The old CapCut folder: every shot numbered in cut order, the song and a shot list",
            },
          ]}
        />
        {film.final && !running && <Button onClick={() => go(stepIndex("post"))}>Go to Post</Button>}
        <Button
          variant="primary"
          size="md"
          onClick={exportFilm}
          disabled={running || empty || !s.ffmpeg}
          title={s.ffmpeg ? "⌘E" : "Needs ffmpeg: brew install ffmpeg"}
        >
          {running ? (
            <>
              <span className="spin" /> Exporting…
            </>
          ) : film.final ? (
            "Export again"
          ) : (
            "Export to Post"
          )}
        </Button>
      </div>
      {hist && <HistoryPanel onClose={() => setHist(false)} />}
      {keys && <Shortcuts onClose={() => setKeys(false)} />}
      {voiceSettings && <VoiceSettings onClose={() => setVoiceSettings(false)} />}
    </div>
  );
}

export function Page() {
  const p = useFilm(),
    s = useEditor();
  // Open this film's edit; save what's unsaved when leaving the page or closing the tab. The short poll notices
  // a write this page hasn't seen (Claude's, or another tab's) while it's open.
  useEffect(() => {
    if (S.pid !== p.id || !S.t) load(p.id);
    startPoll();
    const bye = () => saveOnExit();
    window.addEventListener("beforeunload", bye);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    return () => {
      pv.pause();
      saveOnExit();
      stopPoll();
      window.removeEventListener("beforeunload", bye);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
    };
  }, [p.id]);

  // Files from Finder: dropped on the timeline they land there, anywhere else they go into the library.
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    const at = dropAt(e.clientX, e.clientY) || undefined;
    uploadFiles([...e.dataTransfer.files], at);
  };
  const body = s.error ? (
    <div className="card-error">{s.error}</div>
  ) : !s.t ? (
    <p className="note ed-loading">
      <span className="spin" /> Loading the edit…
    </p>
  ) : (
    <>
      <div className="ed-mid">
        <Library />
        <Stage film={p} />
        <Inspector />
      </div>
      <Timeline />
    </>
  );
  return (
    <div
      className="editor"
      onDragOver={e => e.dataTransfer?.types.includes("Files") && e.preventDefault()}
      onDrop={onDrop}
    >
      <Bar film={p} />
      <ConflictBanner />
      <RenderBar />
      {body}
    </div>
  );
}
