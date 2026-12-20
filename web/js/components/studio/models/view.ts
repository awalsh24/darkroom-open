// A view of a character or a location as the studio edits it: its own picture with versions, drawn from the
// sheet or the location's picture (on the prompt box, locked) and a few words, or uploaded, pasted or chosen from the
// film. A view is sent with every shot it's in, so it has no approval of its own: its sheet or location has that.
import { castOf, nameOf } from "/shared/cast.js";
import { attachChoices, attachFile } from "/shared/attach.js";
import { money } from "../../../util.js";
import { edit, state, type PanelTarget } from "../../../store.js";
import { imageRate } from "../../picture.js";
import { confirmDelete } from "../../../ui/confirmDelete.js";
import { pasteFromClipboard } from "../../../workspace/paste.js";
import {
  addView,
  chooseView,
  copyView,
  generateView,
  openView,
  removeView,
  uploadView,
  useViewVersion,
  viewBusy,
} from "../viewActions.js";
import type { Character, Film, Location, View } from "../../../../../shared/types.js";
import type { StudioModel, TileRowModel } from "../model.js";

export type ViewOwner = "char" | "loc";

interface Owner {
  kind: ViewOwner;
  id: string;
  name: string;
  source: string | null; // what its views are drawn from: the sheet, or the location's picture
  views: View[];
  word: string; // "Sheet", "Picture": the owner's own tile
}

function ownerOf(p: Film, kind: ViewOwner, id: string): Owner | null {
  if (kind === "loc") {
    const l = p.locations.find(x => x.id === id);
    return l ? { kind, id, name: l.name, source: l.still.file, views: l.refs, word: "Picture" } : null;
  }
  const c = castOf(p).find(x => String(x.id) === id);
  return c ? { kind, id, name: nameOf(c), source: c.sheet, views: c.views || [], word: "Sheet" } : null;
}

// The view itself in the page's copy, to change its name or words.
function setView(kind: ViewOwner, id: string, viewId: string, change: Partial<View>) {
  edit(
    p => {
      const list: View[] =
        kind === "loc"
          ? p.locations.find((l: Location) => l.id === id)?.refs || []
          : (id === "main" ? p.character : (p.cast || []).find((c: Character) => c.id === id))?.views || [];
      const v = list.find(x => x.id === viewId);
      if (v) Object.assign(v, change);
    },
    { rerender: true },
  );
}

const viewLabel = (v: View, i: number) => v.caption || `View ${i + 1}`;

// The views in the row under the picture, the open one marked, then "+ View".
export function viewsGroup(p: Film, kind: ViewOwner, id: string, open: string | null): TileRowModel["groups"][number] {
  const o = ownerOf(p, kind, id);
  return {
    key: "views",
    tiles: (o?.views || []).map((v, i) => ({
      key: `view:${v.id}`,
      file: v.file,
      label: viewLabel(v, i),
      current: open === v.id,
      onOpen: () => openView(kind, id, v.id),
    })),
    add: {
      key: "view",
      label: "View",
      title:
        kind === "loc"
          ? "Another view of this place (the reverse angle, the stairs, the view out), sent with every shot here"
          : "A side or back view, or an expression, sent with every key frame this character is in",
      busy: state.busy.has(`viewadd:${kind}:${id}`),
      onClick: () => addView(kind, id),
    },
  };
}

// The id of the view open in the studio for this owner, if any.
export function openViewOf(kind: ViewOwner, id: string): string | null {
  const at = state.viewing,
    pre = `${kind}:${id}:`;
  return at && at.startsWith(pre) ? at.slice(pre.length) : null;
}

export function viewModel(
  p: Film,
  busy: Set<string>,
  kind: ViewOwner,
  id: string,
  viewId: string,
  ownerRow: (open: string) => TileRowModel,
): StudioModel | null {
  const o = ownerOf(p, kind, id),
    at = o ? o.views.findIndex(x => x.id === viewId) : -1;
  if (!o || at < 0) return null;
  const v = o.views[at],
    key = viewBusy(kind, id, viewId),
    working = busy.has(key),
    prompt = v.prompt || "",
    versions = (v.versions || []).map(x => x.file),
    made = (v.versions || []).find(x => x.file === v.file),
    promptChanged = !!v.file && made?.prompt != null && made.prompt.trim() !== prompt.trim();
  const target: PanelTarget = { kind: kind === "loc" ? "loc" : "char", id };
  const blocked = !o.source
    ? kind === "loc"
      ? "Make the location's picture first; a view is drawn from it."
      : "Make the sheet first; a view is drawn from it."
    : prompt.trim()
      ? ""
      : "Write what this view shows first.";
  return {
    id: `view:${kind}:${id}:${viewId}`,
    editorKey: `view:${kind}:${id}:${viewId}`,
    meta: `${o.name} · View ${at + 1} of ${o.views.length}`,
    title: {
      name: v.caption || "",
      fallback: `View ${at + 1}`,
      renameKey: `view:${kind}:${id}:${viewId}`,
      onRename: name => setView(kind, id, viewId, { caption: name }),
    },
    picture: {
      file: v.file,
      versions: v.file && !versions.includes(v.file) ? [...versions, v.file] : versions,
      status: working ? "working" : v.file ? "review" : "empty",
      what: "view",
      label: `${o.name}: ${viewLabel(v, at)}`,
      error: v.error || null,
      onUse: file => useViewVersion(kind, id, viewId, file),
      onUpload: f => uploadView(kind, id, f, viewId),
      onPaste: () => pasteFromClipboard({ kind: "view", id: `${kind}:${id}:${viewId}` }),
      menu: [
        { label: `Back to the ${o.word.toLowerCase()}`, onClick: () => openView(kind, id, null) },
        {
          label: "Delete view",
          danger: true,
          onClick: async () => {
            if (await confirmDelete("view", "It's no longer sent with the shots.")) removeView(kind, id, viewId);
          },
        },
      ],
      choose: {
        groups: attachChoices(p, { kind: target.kind === "loc" ? "loc" : "sheet", id }, o.source ? [o.source] : []),
        onPick: x => {
          const file = attachFile(p, x);
          if (file) chooseView(kind, id, viewId, file);
        },
      },
      drop: `view:${kind}:${id}:${viewId}`,
      workingText: v.file ? "Making a new view… 10 to 40 seconds." : "Drawing the view… 10 to 40 seconds.",
      emptyText: `Draw it from the ${o.word.toLowerCase()} and a few words, or drop, paste, upload or choose a picture.`,
    },
    row: ownerRow(viewId),
    pinned: o.source ? [{ key: "source", file: o.source, name: kind === "loc" ? o.name : `${o.name}'s sheet` }] : [],
    prompt: {
      label: "View prompt",
      value: prompt,
      onChange: x => setView(kind, id, viewId, { prompt: x }),
      placeholder:
        kind === "loc"
          ? "Where the camera is, e.g. the reverse angle, looking back at the door."
          : "What this view shows, e.g. back view, or three-quarter view, angry.",
    },
    refs: null,
    style: null,
    copy: () => copyView(kind, id, viewId),
    copyFix: note => copyView(kind, id, viewId, note),
    generate: {
      hasPicture: !!v.file,
      promptChanged,
      reasons: [],
      blocked,
      run: () => generateView(kind, id, viewId),
      undo: promptChanged ? () => setView(kind, id, viewId, { prompt: made?.prompt || "" }) : null,
      keep: null, // a view has nothing to approve
      price: money(imageRate()),
    },
    update: async note => !!(await generateView(kind, id, viewId, note)),
    approve: null,
    reject: null,
    notes: null,
  };
}
