// Voices: casting, then the script. Casting opens the picker in the right panel (Inspector.tsx); so does clicking a
// script line, for its Make/Again. Each line stays editable in place here, saving to the shot's own vo box (the
// film's document, not the Edit timeline's). Where a take goes on the timeline is a person's call: + puts it at the
// playhead from the right panel, or drag it. Darkroom never places lines by itself.
import { useEffect, useState } from "react";
import { toast } from "../util.js";
import { edit, shotById } from "../store.js";
import { useFilm } from "../react/useFilm.js";
import { spokenLines, type SpokenLine } from "/shared/clips.js";
import type { Shot } from "../../../shared/types.js";
import { S, emit, useEditor } from "./model.js";
import { findVoices } from "./commands.js";
import { setSpokenLine, stripDirections } from "./contract.js";
import { castRows, voiceNameOf, type CastRow } from "./voicecast.js";

// Shots run together into scenes (Shot.scene), consecutively — not grouped across the whole film, since the same
// scene heading can legitimately appear again later (a return to the same room).
function sceneRuns(shots: Shot[]): { scene: string; shots: Shot[] }[] {
  const out: { scene: string; shots: Shot[] }[] = [];
  for (const s of shots) {
    const scene = s.scene || "";
    const last = out[out.length - 1];
    if (last && last.scene === scene) last.shots.push(s);
    else out.push({ scene, shots: [s] });
  }
  return out;
}

function LineRow({
  shot,
  idx,
  line,
  take,
  selected,
}: {
  shot: Shot;
  idx: number;
  line: SpokenLine;
  take: { id: string } | undefined;
  selected: boolean;
}) {
  const [text, setText] = useState(line.text);
  useEffect(() => setText(line.text), [line.text]);
  const commit = () => {
    if (text.trim() && text !== line.text)
      edit(
        () => {
          const sh = shotById(shot.id);
          sh.vo = setSpokenLine(sh.vo, idx, text);
        },
        { rerender: true },
      );
    else setText(line.text);
  };
  const pick = () => {
    S.pickingLine = { shotId: shot.id, idx };
    S.pickingVoice = null;
    emit();
  };
  return (
    <div className={`ed-line${selected ? " sel" : ""}`} onClick={pick} onFocus={pick} role="button" tabIndex={-1}>
      <span className="ed-line-who">
        <i className={`ed-vo-dot${take ? " has" : ""}`} title={take ? "Has audio" : "No audio yet"} />
        <b>{line.speaker}</b>
      </span>
      <textarea
        className="inp"
        rows={1}
        value={text}
        onChange={e => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
        aria-label={`${shot.label || `Shot ${shot.id}`}, ${line.speaker}`}
      />
    </div>
  );
}

export function VoicePanel() {
  const s = useEditor(),
    film = useFilm();
  useEffect(() => {
    if (!s.voiceReady || S.myVoices.length) return;
    findVoices()
      .then(r => {
        S.myVoices = r.mine;
        emit();
      })
      .catch(e => toast(e instanceof Error ? e.message : String(e), { error: true }));
  }, [s.voiceReady]);

  if (!s.voiceReady)
    return (
      <div className="ed-vo">
        <p className="note">
          Voiceover uses your ElevenLabs key. Add <code>ELEVENLABS_API_KEY=…</code> to Darkroom's <code>.env</code> file
          (in ElevenLabs: your profile, then API Keys), then restart Darkroom.
        </p>
      </div>
    );

  const legacyVoices = s.t?.voices || {};
  const takes = s.lib.filter(m => m.origin === "vo");
  const takeFor = (text: string, shotId: string | number) =>
    takes.filter(m => m.text === text && String(m.shotId ?? "") === String(shotId)).pop();

  const rows: CastRow[] = castRows(film, s.lines);
  const scenes = sceneRuns(film.shots)
    .map(g => ({
      ...g,
      shots: g.shots.map(shot => ({ shot, lines: spokenLines(film, shot.vo) })).filter(x => x.lines.length > 0),
    }))
    .filter(g => g.shots.length > 0);

  return (
    <div className="ed-vo">
      {rows.length > 0 && (
        <div className="ed-group">
          <h4>Cast</h4>
          <ul className="ed-cast">
            {rows.map(row => {
              const voiceName = voiceNameOf(film, legacyVoices, row),
                pv = s.voicePreviews[row.key];
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    className="ed-cast-row"
                    onClick={() => {
                      S.pickingVoice = row;
                      S.pickingLine = null;
                      emit();
                    }}
                  >
                    <span className="ed-cast-name">{row.label}</span>
                    <span className="note">{voiceName || ""}</span>
                  </button>
                  {pv && (
                    <button
                      type="button"
                      className="ed-tool"
                      onClick={() => new Audio(pv).play()}
                      aria-label={`Hear ${row.label}'s voice`}
                    >
                      ▶
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {scenes.length > 0 && (
        <div className="ed-group">
          <h4>The script</h4>
          {scenes.map((g, gi) => (
            <div key={gi} className="ed-scene">
              {g.scene && <h5 className="ed-scene-h">{g.scene}</h5>}
              {g.shots.map(({ shot, lines }) =>
                lines.map((line, idx) => (
                  <LineRow
                    key={`${shot.id}-${idx}`}
                    shot={shot}
                    idx={idx}
                    line={{ ...line, text: stripDirections(line.text) }}
                    take={takeFor(line.text, shot.id)}
                    selected={s.pickingLine?.shotId === shot.id && s.pickingLine.idx === idx}
                  />
                )),
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
