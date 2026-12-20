// The left side of Edit: everything that can go on the timeline. Media (the shots and imported video and pictures),
// Sounds (the film's placed effects, room beds and music — approve, reject, flag, select), Voices (casting and the
// script), and Text. Drag a card onto the timeline, or press + to put it at the playhead.
import { Fragment, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { len, type EditItem } from "/shared/edit.js";
import { S, clearPickers, emit, useEditor, type LibItem, type Tab } from "./model.js";
import { addCaptionFromAudio, addFromLibrary, addText, setItemStatus, uploadFiles } from "./commands.js";
import { dropAt, usePoster } from "./Timeline.js";
import { VoicePanel } from "./Voice.js";
import { EditLibHandle } from "./panelSize.js";
import { roleOf, type SoundRole, type SoundStatus } from "./contract.js";
import { toast } from "../util.js";

const TABS: [Tab, string][] = [
  ["media", "Media"],
  ["sounds", "Sounds"],
  ["voices", "Voices"],
  ["text", "Text"],
];

// A card dragged out of the library: a small label follows the pointer, and letting go over the timeline adds it there.
function useLibDrag(onDrop: (at: { time: number; track: string | null }) => void, label: string) {
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const down = (e: RPointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const x0 = e.clientX,
      y0 = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      moved = true;
      setGhost({ x: ev.clientX + 10, y: ev.clientY + 10 });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      setGhost(null);
      if (!moved) return;
      const at = dropAt(ev.clientX, ev.clientY);
      if (at) onDrop(at);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };
  const ghostEl = ghost && (
    <div className="ed-ghost" style={{ left: ghost.x, top: ghost.y }}>
      {label}
    </div>
  );
  return { down, ghostEl };
}

// A shot card with a chain behind it (its start, middle and last frame) shows a disclosure chip to open it, so a
// specific still can be grabbed instead of the whole clip.
interface Frames {
  count: number;
  open: boolean;
  onToggle: () => void;
}

function LibCard({ m, used, frames }: { m: LibItem; used: boolean; frames?: Frames }) {
  const pic = usePoster(m.file, m.thumb, m.type);
  const { down, ghostEl } = useLibDrag(at => addFromLibrary(m.id, at), m.name);
  return (
    <div
      className={`ed-lib k-${m.type}${used ? "" : " dim"}`}
      onPointerDown={down}
      onDoubleClick={() => addFromLibrary(m.id)}
      title={m.name}
    >
      <div className="ed-lib-pic" style={pic && m.type !== "audio" ? { backgroundImage: `url("${pic}")` } : undefined}>
        {m.type === "audio" && <span className="ed-lib-note">♪</span>}
        {m.dur ? <span className="ed-lib-dur">{m.dur.toFixed(1)}s</span> : null}
        {frames && (
          <button
            type="button"
            className="ed-lib-frames"
            onClick={e => {
              e.stopPropagation();
              frames.onToggle();
            }}
            onDoubleClick={e => e.stopPropagation()}
            aria-expanded={frames.open}
            aria-label={frames.open ? "Hide this shot's frames" : `Show this shot's ${frames.count} frames`}
            title="Its start, middle and last frame, to grab one as a still"
          >
            {frames.open ? "▾" : "▸"} {frames.count}
          </button>
        )}
        <button
          type="button"
          className="ed-add"
          onClick={() => addFromLibrary(m.id)}
          aria-label={`Add ${m.name} at the playhead`}
        >
          +
        </button>
      </div>
      {ghostEl}
    </div>
  );
}

// Nested items (the frames a clip's chain is made of, LibraryItem's `part`) follow their shot's own card in order,
// so each run of parts groups back under the parent right before it.
function chainsOf(list: LibItem[]): { parent: LibItem; parts: LibItem[] }[] {
  const chains: { parent: LibItem; parts: LibItem[] }[] = [];
  for (const m of list) {
    if (!m.part) chains.push({ parent: m, parts: [] });
    else chains[chains.length - 1]?.parts.push(m);
  }
  return chains;
}

function toggled(open: Set<string>, id: string): Set<string> {
  const next = new Set(open);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function Group({ title, list, used }: { title: string; list: LibItem[]; used: Set<string> }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (!list.length) return null;
  return (
    <div className="ed-group">
      <h4>{title}</h4>
      <div className="ed-libgrid">
        {chainsOf(list).map(({ parent, parts }) => (
          <Fragment key={parent.id}>
            <LibCard
              m={parent}
              used={used.has(parent.file)}
              frames={
                parts.length
                  ? {
                      count: parts.length,
                      open: open.has(parent.id),
                      onToggle: () => setOpen(s => toggled(s, parent.id)),
                    }
                  : undefined
              }
            />
            {parts.length > 0 && open.has(parent.id) && (
              <div className="ed-shot-frames">
                {parts.map(p => (
                  <LibCard key={p.id} m={p} used={used.has(p.file)} />
                ))}
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function Import({ accept, what }: { accept: string; what: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="ed-drop">
      <span>
        Drop {what} anywhere on Edit, or{" "}
        <button type="button" className="linkbtn" onClick={() => input.current?.click()}>
          choose files
        </button>
        .
      </span>
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        hidden
        onChange={e => {
          const files = [...(e.target.files || [])];
          e.target.value = "";
          if (files.length) uploadFiles(files);
        }}
      />
    </div>
  );
}

function MediaTab() {
  const s = useEditor(),
    used = new Set(s.t!.items.map(i => i.file || ""));
  return (
    <>
      <Import accept="video/*,image/*" what="video or pictures" />
      <Group title="Shots" list={s.lib.filter(m => m.origin === "shot")} used={used} />
      <Group title="Imported" list={s.lib.filter(m => m.origin === "upload" && m.type !== "audio")} used={used} />
    </>
  );
}

// + Add sound: opens an empty new sound (prompt, Effect/Room, Generate) in the right panel (Inspector.tsx),
// rather than a box inline here.
function AddSound() {
  return (
    <button
      type="button"
      className="ed-snd-add"
      onClick={() => {
        clearPickers();
        S.addingSound = true;
        S.sel.clear();
        emit();
      }}
    >
      + Add sound
    </button>
  );
}

const ROLE_WORD: Record<SoundRole, string> = {
  voice: "Voice",
  effect: "Effect",
  room: "Room",
  music: "Music",
  foley: "Foley",
};

// One row per sound item already on the timeline (not a library card to drag — clicking selects it, same as
// clicking it on the timeline itself). Voiceover doesn't show here; it's reviewed from the Voices tab instead.
function SoundRow({ it, lib }: { it: EditItem; lib: LibItem | undefined }) {
  const role = roleOf({ role: (it as unknown as { role?: SoundRole }).role, origin: lib?.origin, type: it.type });
  const flag = (it as unknown as { flag?: string | null }).flag;
  const status = (it as unknown as { status?: SoundStatus }).status;
  const prompt = (it as unknown as { prompt?: string }).prompt || lib?.text;
  const [busy, setBusy] = useState<SoundStatus | null>(null);
  const mark = async (next: SoundStatus) => {
    setBusy(next);
    try {
      await setItemStatus(it.id, status === next ? "draft" : next);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { error: true });
    }
    setBusy(null);
  };
  return (
    <div
      className={`ed-snd-row${S.sel.has(it.id) ? " sel" : ""}${status === "rejected" ? " rejected" : ""}`}
      role="button"
      tabIndex={0}
      title={prompt}
      onClick={() => {
        clearPickers();
        S.sel = new Set([it.id]);
        emit();
      }}
      onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          clearPickers();
          S.sel = new Set([it.id]);
          emit();
        }
      }}
    >
      <span className={`ed-snd-dot role-${role}`} title={ROLE_WORD[role]} />
      <span className="ed-snd-name">{it.name}</span>
      <span className="ed-snd-len">{it.freeze == null ? `${len(it).toFixed(1)}s` : "loop"}</span>
      {flag && (
        <span className="ed-snd-flag" title={flag} aria-label={`Flagged: ${flag}`}>
          ⚑
        </span>
      )}
      <span className="ed-snd-act">
        <button
          type="button"
          className="approve"
          aria-pressed={status === "approved"}
          aria-label="Approve"
          title="Approve"
          disabled={!!busy}
          onClick={e => {
            e.stopPropagation();
            mark("approved");
          }}
        >
          ✓
        </button>
        <button
          type="button"
          className="reject"
          aria-pressed={status === "rejected"}
          aria-label="Reject"
          title="Reject"
          disabled={!!busy}
          onClick={e => {
            e.stopPropagation();
            mark("rejected");
          }}
        >
          ✗
        </button>
      </span>
    </div>
  );
}

function SoundsTab() {
  const s = useEditor(),
    t = s.t!;
  const used = new Set(t.items.map(i => i.file || ""));
  const libFor = (it: EditItem) => s.lib.find(m => m.file === it.file);
  const placed = t.items
    .filter(it => it.type === "audio")
    .filter(
      it => roleOf({ role: (it as unknown as { role?: SoundRole }).role, origin: libFor(it)?.origin }) !== "voice",
    )
    .sort((a, b) => a.start - b.start);
  return (
    <>
      <AddSound />
      <div className="ed-snd-list">
        {placed.map(it => (
          <SoundRow key={it.id} it={it} lib={libFor(it)} />
        ))}
      </div>
      {!placed.length && <p className="note">No sounds on the timeline yet.</p>}
      <Import accept="audio/*" what="music or sound effects" />
      <Group title="Music" list={s.lib.filter(m => m.origin === "song")} used={used} />
      <Group title="Imported audio" list={s.lib.filter(m => m.origin === "upload" && m.type === "audio")} used={used} />
    </>
  );
}

// A caption transcribed from one of the film's own audio clips (feature: captions): a small list of what's in the
// library's audio (voiceover takes first, since that's almost always what a caption is for), click one to send it
// to ElevenLabs' Scribe and place the words it comes back with as a new caption at the playhead.
function CaptionPicker({ lib }: { lib: LibItem[] }) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    box = useRef<HTMLDivElement>(null);
  const audio = lib.filter(m => m.type === "audio");
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  const pick = async (file: string) => {
    setBusy(true);
    try {
      await addCaptionFromAudio(file);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };
  return (
    <div className="ed-caption-pick" ref={box}>
      <button
        type="button"
        className="ed-lib k-text ed-textcard"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        disabled={!audio.length}
        title={audio.length ? "Transcribe one of the film's audio clips into a caption" : "No audio in the film yet"}
      >
        <b>Captions</b>
        <span className="note">{busy ? "Transcribing…" : "From the voiceover, auto-timed"}</span>
      </button>
      {open && (
        <ul className="pick-list" role="listbox" aria-label="Caption from which audio?">
          {audio.map(m => (
            <li key={m.id}>
              <button type="button" role="option" onClick={() => pick(m.file)}>
                {m.name}
                {m.origin === "vo" && <span className="note"> · Voiceover</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TextTab() {
  const s = useEditor(),
    { down, ghostEl } = useLibDrag(at => addText(at), "Text");
  return (
    <>
      <p className="note">
        Click to add text at the playhead, or drag it onto the timeline. Change the words and style on the right.
      </p>
      <div
        className="ed-lib k-text ed-textcard"
        onPointerDown={down}
        onClick={() => addText()}
        role="button"
        tabIndex={0}
      >
        <b>Text</b>
        <span className="note">White, bold, outlined</span>
        {ghostEl}
      </div>
      <CaptionPicker lib={s.lib} />
    </>
  );
}

export function Library() {
  const s = useEditor();
  return (
    <aside className="ed-left" aria-label="Library">
      <div className="ed-left-scroll">
        <div className="ed-tabs" role="tablist">
          {TABS.map(([k, n]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={s.tab === k}
              onClick={() => {
                S.tab = k;
                emit();
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <div className="ed-panel" role="tabpanel">
          {s.tab === "media" ? (
            <MediaTab />
          ) : s.tab === "sounds" ? (
            <SoundsTab />
          ) : s.tab === "text" ? (
            <TextTab />
          ) : (
            <VoicePanel />
          )}
        </div>
      </div>
      <EditLibHandle />
    </aside>
  );
}
