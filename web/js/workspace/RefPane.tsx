// The References pane on the left of Frames and Animate (the asset bin before): every picture a shot can send,
// in one scrolling list (locations, characters, props, then the film's frames, each new frame added at the end), all
// the same tile as the Locations and Characters strip (StripTile). Collapsed to a slim rail by default, so the frame
// gets the room; open it to browse. Click a tile to send it with this shot's frame (a white outline and a tag say how
// it's used), drag it onto the prompt box, or double-click or ✎ to change it in the side panel.
import { useState } from "react";
import { castOf, nameOf, shotCharIds } from "/shared/cast.js";
import { contRef, groupItems, groupRoot, settingsInOrder } from "/shared/frames.js";
import { assetUrl } from "../store.js";
import { useFilm } from "../react/useFilm.js";
import { selectShot } from "../navigate.js";
import { IconButton } from "../ui/Button.js";
import { addShotRef, removeShotRef } from "../components/frameActions.js";
import { addView } from "../components/studio/viewActions.js";
import { pictureStatus } from "./status.js";
import { StripTile, type StripItem } from "./StripTile.js";
import { RecentlyDeleted } from "./RecentlyDeleted.js";
import {
  addAngle,
  addCharacter,
  addLocation,
  openPanel,
  toggleCharacter,
  toggleLocationRef,
  toggleProp,
} from "./actions.js";
import type { Film, Location, Shot } from "../../../shared/types.js";

const OPEN_KEY = "darkroom.refPane";

function savedOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "open";
  } catch {
    return false;
  }
}
function saveOpen(open: boolean) {
  try {
    if (open) localStorage.setItem(OPEN_KEY, "open");
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    // a private window: the pane just starts collapsed next time
  }
}

interface Tile {
  item: StripItem;
  inUse: boolean;
  use: () => void;
}
interface Group {
  key: string;
  title: string;
  tiles: Tile[];
  add?: { label: string; onClick: () => void };
}

// How a location picture is used on the shot, if at all.
function locRole(s: Shot | null, l: Location): string {
  if (!s) return "";
  if (s.loc === l.id) return s.base === "loc" ? "Changed" : "Location";
  if (l.still.file && s.refs.some(r => r.file === l.still.file)) return "Reference";
  return "";
}

function locationGroups(p: Film, s: Shot | null): Group[] {
  const all = settingsInOrder(p).filter(l => !l.anchor),
    roots = [...new Map(all.map(l => [groupRoot(p, l).id, groupRoot(p, l)])).values()];
  return roots.map(g => ({
    key: `loc:${g.id}`,
    title: g.name,
    tiles: groupItems(p, all, g).map(l => {
      const role = locRole(s, l);
      return {
        inUse: !!role,
        use: () => s && toggleLocationRef(s, l),
        item: {
          key: `loc:${l.id}`,
          name: l.id === g.id ? "Main" : l.name.replace(`${g.name}: `, ""),
          src: l.still.file ? assetUrl(l.still.file) : null,
          label: "No picture",
          mark: { status: pictureStatus("loc", l, l.still), what: "Picture" },
          attach: l.still.file ? `loc:${l.id}` : null,
          tag: role,
          edit: { label: `Change ${l.name}`, onClick: () => openPanel({ kind: "loc", id: l.id }) },
        },
      };
    }),
    add: {
      label: "+ angle",
      onClick: () => {
        const id = addAngle(g.id);
        if (id) openPanel({ kind: "loc", id });
      },
    },
  }));
}

function characterGroups(p: Film, s: Shot | null): Group[] {
  const inShot = s ? shotCharIds(s) : [];
  return castOf(p).map(c => {
    const id = String(c.id),
      on = inShot.includes(id),
      use = () => s && toggleCharacter(s, id),
      edit = { label: `Change ${nameOf(c)}`, onClick: () => openPanel({ kind: "char", id }) };
    const tile = (key: string, name: string, file: string | null): Tile => ({
      inUse: on,
      use,
      item: {
        key,
        name,
        src: file ? assetUrl(file) : null,
        label: "No picture",
        attach: c.sheet ? `sheet:${id}` : null, // any of their pictures dragged in puts the character in the shot
        tag: on ? "In shot" : "",
        edit,
      },
    });
    return {
      key: `char:${id}`,
      title: nameOf(c),
      tiles: [
        tile(`char:${id}`, "Sheet", c.sheet),
        ...(c.views || []).map((v, i) => tile(`view:${id}:${v.id}`, v.caption || `View ${i + 1}`, v.file)),
      ],
      add: {
        label: "+ view",
        onClick: () => {
          openPanel({ kind: "char", id });
          addView("char", id);
        },
      },
    };
  });
}

function propGroup(p: Film, s: Shot | null): Group[] {
  const props = p.props || [];
  if (!props.length) return [];
  return [
    {
      key: "props",
      title: "Props",
      tiles: props.map(x => {
        const on = !!s && s.props.includes(x.id);
        return {
          inUse: on,
          use: () => s && toggleProp(s, x.id),
          item: {
            key: `prop:${x.id}`,
            name: x.name,
            src: x.sheet ? assetUrl(x.sheet) : null,
            label: "No picture",
            attach: x.sheet ? `file:${x.sheet}` : null,
            tag: on ? "In shot" : "",
            edit: { label: `Change ${x.name}`, onClick: () => openPanel({ kind: "prop", id: x.id }) },
          },
        };
      }),
    },
  ];
}

// Every other shot's start frame, in film order.
function frameGroup(p: Film, s: Shot | null): Group[] {
  const cont = s && s.contRef && s.contRef !== "none" ? contRef(p, s)?.file : null;
  const tiles = p.shots.flatMap((x, i): Tile[] => {
    const file = x.frame.file;
    if (!file || x === s) return [];
    const ref = !!s && s.refs.some(r => r.file === file),
      tag = ref ? "Reference" : cont === file ? "Continuity" : "";
    return [
      {
        inUse: !!tag,
        use: () => s && (ref ? removeShotRef(s.id, file) : addShotRef(s.id, file)),
        item: {
          key: `kf:${x.id}`,
          name: `Shot ${i + 1}`,
          title: `Shot ${i + 1}${x.label ? `: ${x.label}` : ""}`,
          src: assetUrl(file),
          mark: { status: pictureStatus("kf", x, x.frame), what: "Frame" },
          attach: `file:${file}`,
          tag,
          edit: { label: `Open shot ${i + 1}`, onClick: () => selectShot(x.id) },
        },
      },
    ];
  });
  return tiles.length ? [{ key: "frames", title: "Frames", tiles }] : [];
}

function Section({ title, groups }: { title: string; groups: Group[] }) {
  if (!groups.length) return null;
  return (
    <section className="ref-section" aria-label={title}>
      <h3 className="ref-section-title">{title}</h3>
      {groups.map(g => (
        <div className="bin-group" key={g.key} role="group" aria-label={g.title}>
          {g.title !== title && <h4>{g.title}</h4>}
          {/* A shot's frame is cropped to the film's shape at export, so it keeps that shape here too
              (bin-grid-frames); every other reference picture (location, character, prop) shows in its own shape. */}
          <div className={`bin-grid ${title === "Frames" ? "bin-grid-frames" : ""}`}>
            {g.tiles.map(t => (
              <StripTile key={t.item.key} item={t.item} on={t.inUse} onPick={t.use} pressed />
            ))}
            {g.add && (
              <button type="button" className="strip-add" onClick={g.add.onClick}>
                {g.add.label}
              </button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

export function RefPane({ shot }: { shot: Shot | null }) {
  const p = useFilm(),
    [open, setOpen] = useState(savedOpen);
  const toggle = (to: boolean) => {
    setOpen(to);
    saveOpen(to);
  };
  if (!open)
    return (
      <aside className="bin ref-pane is-collapsed" aria-label="References">
        <button
          type="button"
          className="ref-rail"
          onClick={() => toggle(true)}
          aria-expanded="false"
          title="Show every picture a shot can send"
        >
          <span aria-hidden="true">▸</span>
          <span className="ref-rail-label">References</span>
        </button>
      </aside>
    );
  const n = shot ? p.shots.indexOf(shot) + 1 : 0;
  return (
    <aside className="bin ref-pane" aria-label="References">
      <header className="ref-head">
        <b>References</b>
        <RecentlyDeleted />
        <IconButton label="Hide references" onClick={() => toggle(false)}>
          ◂
        </IconButton>
      </header>
      <div className="bin-scroll">
        <Section title="Locations" groups={locationGroups(p, shot)} />
        <Section title="Characters" groups={characterGroups(p, shot)} />
        <Section title="Props" groups={propGroup(p, shot)} />
        <Section title="Frames" groups={frameGroup(p, shot)} />
        <div className="ref-new">
          <button type="button" className="btn sm" onClick={() => openPanel({ kind: "loc", id: addLocation() })}>
            + Location
          </button>
          <button type="button" className="btn sm" onClick={() => openPanel({ kind: "char", id: addCharacter() })}>
            + Character
          </button>
        </div>
      </div>
      <p className="bin-hint">
        <b>Click</b> to send with shot {n || "–"} · <b>drag</b> onto the prompt · <b>double-click</b> to change it
      </p>
    </aside>
  );
}
