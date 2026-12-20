// The set map: a top-down floor plan per location. Drag the landmarks into place, then for each shot
// place the camera, aim it, and put him where he stands. The sentence under the map is what gets
// added to that shot's key frame prompt. Everything here is page text, saved like any other edit.
import { useRef, useState, type PointerEvent } from "react";
import { layoutLine, flips, defaultCam, FOV } from "/shared/layout.js";
import { edit, locById, P, render, shotById, state } from "../store.js";
import { Panel } from "../react/fields.js";
import type { Location, MapCamera, Shot } from "../../../shared/types.js";

const picked: Record<string, string> = {}; // location id -> the shot selected on its map
const closed = new Set<string>();

const shotsAt = (l: Location) => P().shots.filter(s => s.loc === l.id);
const no = (s: Shot) => P().shots.indexOf(s) + 1;
const selShot = (l: Location) => {
  const xs = shotsAt(l);
  return xs.find(s => String(s.id) === String(picked[l.id])) || xs[0] || null;
};
const rad = (d: number) => (d * Math.PI) / 180;
const ahead = (c: MapCamera, len: number, off = 0) => ({
  x: c.x + Math.sin(rad((c.dir || 0) + off)) * len,
  y: c.y - Math.cos(rad((c.dir || 0) + off)) * len,
});
const f1 = (n: number) => Math.round(n * 10) / 10;
const GRID = [10, 20, 30, 40, 50, 60, 70, 80, 90];

function pick(l: Location, id: Shot["id"]) {
  picked[l.id] = String(id);
  state.openPanels.add(`map:${l.id}`);
  render();
}

// The drawing itself. Only this redraws while dragging, so the pointer is never lost.
function Drawing({ loc: l }: { loc: Location }) {
  const xs = shotsAt(l),
    s = selShot(l),
    placed = xs.filter(x => x.mapCam),
    cam = s?.mapCam,
    aim = cam ? ahead(cam, 16) : null;
  return (
    <>
      <rect x="0" y="0" width="100" height="100" className="m-floor" />
      {GRID.flatMap(k => [
        <line key={`v${k}`} x1={k} y1="0" x2={k} y2="100" className="m-grid" />,
        <line key={`h${k}`} x1="0" y1={k} x2="100" y2={k} className="m-grid" />,
      ])}
      {placed.flatMap(x => {
        const c = x.mapCam as MapCamera,
          a = ahead(c, 30, -FOV / 2),
          b = ahead(c, 30, FOV / 2),
          on = x === s;
        return [
          <polygon
            key={`w${x.id}`}
            points={`${f1(c.x)},${f1(c.y)} ${f1(a.x)},${f1(a.y)} ${f1(b.x)},${f1(b.y)}`}
            className={`m-wedge ${on ? "on" : ""}`}
          />,
          on ? null : (
            <g key={`c${x.id}`} className="m-cam-other" onClick={() => pick(l, x.id)}>
              <circle cx={f1(c.x)} cy={f1(c.y)} r="2.6" />
              <text x={f1(c.x)} y={f1(c.y + 1.1)} className="m-num">
                {no(x)}
              </text>
            </g>
          ),
        ];
      })}
      {l.map?.landmarks?.map(m => (
        <g key={m.id} className="m-lm" data-part="lm" data-id={m.id}>
          <circle cx={f1(m.x)} cy={f1(m.y)} r="2.4" />
          <text x={f1(m.x)} y={f1(m.y - 3.6)} className="m-label">
            {m.name || "?"}
          </text>
        </g>
      ))}
      {s?.mapSubj && (
        <g className="m-him" data-part="subj">
          <circle cx={f1(s.mapSubj.x)} cy={f1(s.mapSubj.y)} r="2.2" />
          <text x={f1(s.mapSubj.x)} y={f1(s.mapSubj.y + 5.6)} className="m-label">
            him
          </text>
        </g>
      )}
      {s && cam && aim && (
        <>
          <line x1={f1(cam.x)} y1={f1(cam.y)} x2={f1(aim.x)} y2={f1(aim.y)} className="m-aimline" />
          <g className="m-cam" data-part="cam">
            <circle cx={f1(cam.x)} cy={f1(cam.y)} r="3" />
            <text x={f1(cam.x)} y={f1(cam.y + 1.2)} className="m-num dark">
              {no(s)}
            </text>
          </g>
          <circle cx={f1(aim.x)} cy={f1(aim.y)} r="2" className="m-aim" data-part="aim">
            <title>Drag to aim the camera</title>
          </circle>
        </>
      )}
    </>
  );
}

interface Drag {
  part: string;
  id?: string;
  shotId: Shot["id"] | null;
}

function point(svg: SVGSVGElement, e: PointerEvent) {
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const q = pt.matrixTransform(svg.getScreenCTM()?.inverse());
  return { x: Math.max(0, Math.min(100, q.x)), y: Math.max(0, Math.min(100, q.y)) };
}

function MapDrawing({ loc, onMove }: { loc: Location; onMove: () => void }) {
  const drag = useRef<Drag | null>(null),
    [moving, setMoving] = useState(false);
  const down = (e: PointerEvent<SVGSVGElement>) => {
    const h = (e.target as Element).closest("[data-part]") as SVGElement | null;
    if (!h) return;
    e.preventDefault();
    const s = selShot(loc);
    drag.current = { part: h.dataset.part as string, id: h.dataset.id, shotId: s ? s.id : null };
    e.currentTarget.setPointerCapture(e.pointerId);
    setMoving(true);
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    // Look the objects up each time: a save that lands mid-drag replaces the project object.
    const l = locById(loc.id),
      s = d.shotId === null ? null : shotById(d.shotId),
      q = point(e.currentTarget, e);
    if (d.part === "lm") {
      const m = l.map?.landmarks?.find(x => x.id === d.id);
      if (m) Object.assign(m, { x: f1(q.x), y: f1(q.y) });
    } else if (d.part === "cam" && s?.mapCam) s.mapCam = { ...s.mapCam, x: f1(q.x), y: f1(q.y) };
    else if (d.part === "subj" && s) s.mapSubj = { x: f1(q.x), y: f1(q.y) };
    else if (d.part === "aim" && s?.mapCam)
      s.mapCam.dir = Math.round(((Math.atan2(q.x - s.mapCam.x, -(q.y - s.mapCam.y)) * 180) / Math.PI + 360) % 360);
    onMove();
  };
  const end = () => {
    if (!drag.current) return;
    drag.current = null;
    setMoving(false);
    edit(() => {}, { rerender: true });
  };
  return (
    <svg
      className={`map ${moving ? "dragging" : ""}`.trim()}
      viewBox="-4 -4 108 108"
      role="img"
      aria-label={`Set map of ${loc.name}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <Drawing loc={loc} />
    </svg>
  );
}

function Landmarks({ loc: l, onChange }: { loc: Location; onChange: () => void }) {
  const [name, setName] = useState("");
  const add = () => {
    const typed = name.trim();
    if (!typed) return;
    setName("");
    const n = l.map?.landmarks?.length || 0,
      id = "lm" + Date.now().toString(36);
    state.openPanels.add(`map:${l.id}`);
    edit(
      () => {
        locById(l.id).map?.landmarks?.push({ id, name: typed, x: 30 + ((n * 17) % 45), y: 25 + ((n * 23) % 40) });
      },
      { rerender: true },
    );
  };
  return (
    <div>
      <div className="f">Landmarks</div>
      <div className="lm-list">
        {l.map?.landmarks?.map(m => (
          <div className="lm-row" key={m.id}>
            <input
              className="inp"
              id={`lm-${l.id}-${m.id}`}
              value={m.name || ""}
              onChange={e => {
                edit(() => {
                  m.name = e.target.value;
                });
                onChange();
              }}
              aria-label="Landmark name"
            />
            <button
              className="btn sm ghost"
              onClick={() =>
                edit(
                  () => {
                    const map = locById(l.id).map;
                    if (map) map.landmarks = (map.landmarks || []).filter(x => x.id !== m.id);
                  },
                  { rerender: true },
                )
              }
              aria-label={`Remove ${m.name}`}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <div className="lm-row">
        <input
          className="inp"
          id={`lm-new-${l.id}`}
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder="e.g. stairs, pool, back door"
          aria-label="New landmark"
        />
        <button className="btn sm" onClick={add}>
          Add
        </button>
      </div>
      <p className="note">Name things the prompts mention: the stairs, the pool, the door, the sun.</p>
    </div>
  );
}

function placeCamera(l: Location, s: Shot, on: boolean) {
  picked[l.id] = String(s.id);
  edit(
    p => {
      const shot = shotById(s.id);
      shot.mapCam = on ? defaultCam(p, shot) : null;
      if (!on) shot.mapSubj = null;
    },
    { rerender: true },
  );
}

function placeSubject(s: Shot, on: boolean) {
  edit(
    () => {
      const shot = shotById(s.id),
        spot = shot.mapCam ? ahead(shot.mapCam, 22) : null;
      shot.mapSubj = on && spot ? { x: f1(spot.x), y: f1(spot.y) } : null;
    },
    { rerender: true },
  );
}

function SelectedShot({ loc: l, shot: s }: { loc: Location; shot: Shot }) {
  const line = layoutLine(l, s);
  return (
    <div className="stack tight">
      <div className="f">
        Shot {no(s)}: {s.label}
      </div>
      <div className="row-btns">
        {s.mapCam ? (
          <button className="btn sm ghost" onClick={() => placeCamera(l, s, false)}>
            Remove camera
          </button>
        ) : (
          <button className="btn sm" onClick={() => placeCamera(l, s, true)}>
            Place the camera
          </button>
        )}{" "}
        {s.mapCam &&
          (s.mapSubj ? (
            <button className="btn sm ghost" onClick={() => placeSubject(s, false)}>
              Remove him
            </button>
          ) : (
            <button className="btn sm" onClick={() => placeSubject(s, true)}>
              Place him
            </button>
          ))}
      </div>
      <div className="map-line">
        {line ||
          (s.mapCam
            ? "Add landmarks so the prompt can say where things are."
            : "Not placed yet: this shot's prompt gets no layout sentence.")}
      </div>
      {s.mapCam && (
        <p className="note">
          Added to shot {no(s)}'s key frame prompt and its last frame. Generate the key frame again to use it.
        </p>
      )}
    </div>
  );
}

export function SetMap({ loc: l }: { loc: Location }) {
  const [, redraw] = useState(0),
    bump = () => redraw(n => n + 1);
  const xs = shotsAt(l),
    s = selShot(l),
    marks = l.map?.landmarks || [];
  const flipped = flips(P()).filter(f => P().shots[f.from - 1].loc === l.id);
  // Open once it has landmarks, unless you closed it.
  const id = `map:${l.id}`,
    open = state.openPanels.has(id) || (marks.length > 0 && !closed.has(l.id));
  return (
    <Panel
      id={id}
      className="panel pad setmap-wrap"
      open={open}
      onToggle={now => {
        if (now) closed.delete(l.id);
        else closed.add(l.id);
      }}
      summary={
        <>
          <b>Set map</b>{" "}
          <span className="note">
            {marks.length
              ? `${marks.length} landmark${marks.length === 1 ? "" : "s"} · ${xs.filter(x => x.mapCam).length} of ${xs.length} shots placed`
              : "Top-down plan of this place, so left and right never flip between shots"}
          </span>
        </>
      }
    >
      <div className="setmap">
        <div className="map-col">
          <MapDrawing loc={l} onMove={bump} />
          <p className="note">
            Top of the map is the far side of the set. Drag landmarks to where they are. For the selected shot, drag the
            camera, the small dot to aim it, and “him”.
          </p>
        </div>
        <div className="stack map-side">
          <Landmarks loc={l} onChange={bump} />
          {xs.length ? (
            <div>
              <div className="f">Shots here</div>
              <div className="map-shots">
                {xs.map(x => (
                  <button
                    key={x.id}
                    className={`btn sm ${x === s ? "primary" : "ghost"}`}
                    onClick={() => pick(l, x.id)}
                  >
                    Shot {no(x)}
                    {x.mapCam ? " ✓" : ""}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="note">No shots use this location yet.</p>
          )}
          {s && <SelectedShot loc={l} shot={s} />}
          {flipped.map(f => (
            <div className="warn" key={`${f.from}-${f.name}`}>
              <b>
                Shot {f.from} → {f.to}: the {f.name} jumps from screen-{f.was} to screen-{f.now}.
              </b>{" "}
              The camera crossed the line. Fine if it's a deliberate reverse angle; otherwise move shot {f.to}'s camera
              back to the same side.
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}
