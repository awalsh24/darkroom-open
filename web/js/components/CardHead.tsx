// The title row of every editor and card (characters and props too): the name with a pencil that shows on hover (click to rename,
// Enter or click away to save, Esc to cancel), and an ✕ in the card's top-right corner that deletes it: right away
// when it holds no picture, after a warning when it does.
import { useEffect, useRef, useState } from "react";
import { askConfirm } from "../ui/ConfirmDialog.js";
import { confirmDelete } from "../ui/confirmDelete.js";
import { act, edit, P, projectPost, render, state, syncUrl } from "../store.js";
import { useStore } from "../react/useFilm.js";
import type { ItemId, Location, Shot } from "../../../shared/types.js";

type CardKind = "loc" | "kf";

const itemOf = (kind: CardKind, id: ItemId) =>
  kind === "loc" ? P().locations.find(l => l.id === id) : P().shots.find(s => String(s.id) === String(id));
const nameOf = (kind: CardKind, it?: Shot | Location) =>
  (kind === "loc" ? (it as Location)?.name : (it as Shot)?.label) || "";

function rename(kind: CardKind, id: ItemId, v: string) {
  const it = itemOf(kind, id);
  if (!it) return;
  edit(
    () => {
      if (kind === "loc") (it as Location).name = v;
      else (it as Shot).label = v;
    },
    { rerender: true },
  );
}

export function RenameBox({ value: start, onSave }: { value: string; onSave: (v: string | null) => void }) {
  const [value, setValue] = useState(start),
    box = useRef<HTMLInputElement>(null),
    done = useRef(false);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    box.current?.select();
  }, []);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = value.trim();
    onSave(keep && v && v !== start ? v : null);
  };
  return (
    <h3 className="ctitle">
      <input
        className="inp ctitle-inp"
        ref={box}
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            finish(e.key === "Enter");
          }
        }}
        aria-label="Name"
      />
    </h3>
  );
}

// The one title every editor and card uses: the name, and a pencil on hover to rename it in place. renameKey says
// which title is being renamed (one at a time); onRename saves the new name.
export function EditableTitle({
  name,
  fallback = "Untitled",
  renameKey,
  onRename,
}: {
  name: string;
  fallback?: string;
  renameKey: string;
  onRename: (v: string) => void;
}) {
  const { renaming } = useStore();
  if (renaming === renameKey)
    return (
      <RenameBox
        value={name}
        onSave={v => {
          state.renaming = null;
          if (v) onRename(v);
          else render();
        }}
      />
    );
  return (
    <h3 className="ctitle">
      <span>{name || fallback}</span>{" "}
      <button
        className="ctitle-pen"
        onClick={() => {
          state.renaming = renameKey;
          render();
        }}
        aria-label="Rename"
        title="Rename"
      >
        ✎
      </button>
    </h3>
  );
}

export function CardTitle({ kind, id }: { kind: CardKind; id: ItemId }) {
  return (
    <EditableTitle
      name={nameOf(kind, itemOf(kind, id))}
      renameKey={`${kind}:${id}`}
      onRename={v => rename(kind, id, v)}
    />
  );
}

const settingUsers = (users: number[]) =>
  users.length
    ? `Frame${users.length > 1 ? "s" : ""} ${users.join(", ")} use${users.length > 1 ? "" : "s"} it and will have no setting picture.`
    : undefined;

export async function deleteSetting(l: Location) {
  const p = P(),
    id = l.id,
    users = p.shots.flatMap((s, i) => (s.loc === id ? [i + 1] : []));
  // Always asked, as a character is, empty or not.
  if (!(await confirmDelete(l.anchor ? "look picture" : "location", settingUsers(users)))) return;
  edit(
    () => {
      p.locations = p.locations.filter(x => x.id !== id);
      for (const s of p.shots) if (s.loc === id) s.loc = "";
    },
    { rerender: true },
  );
}

// Deleting shot n asks first when it has a picture or clip (here and in the Walkthrough, which holds the delete).
export async function confirmDeleteShot(it: Shot, n: number): Promise<boolean> {
  const filled = !!(it.frame.file || it.clip?.file || it.end?.file);
  if (!filled) return true;
  return askConfirm({
    title: `Are you sure you want to delete shot ${n}${it.label ? `, "${it.label}"` : ""}?`,
    body: `Its picture${it.clip?.file ? " and clip go" : " goes"} with it. The shots after it move up one number.`,
    confirmLabel: "Delete shot",
    danger: true,
  });
}

// A real delete: kept server-side in Recently Deleted, not just filtered out of the page's own list, so
// it can come back. The list shrinks and the selection falls back the moment this is clicked (act()'s optimistic),
// not after the round trip.
export async function deleteShot(it: Shot) {
  const p = P(),
    n = p.shots.indexOf(it) + 1,
    wasSelected = state.shot === String(it.id);
  if (!(await confirmDeleteShot(it, n))) return;
  await act(`shot:${it.id}`, () => projectPost(`/shots/${encodeURIComponent(it.id)}/delete`), {
    optimistic: () => {
      p.shots = p.shots.filter(s => s !== it);
      // Frames and Animate show the selected shot; without a new one they fall back to the start and the strip jumps.
      if (wasSelected) {
        state.shot = shotInPlaceOf(n - 1, p.shots);
        syncUrl("replace");
      }
    },
  });
}

// The shot that took the removed one's place, or the one before it when it was last.
export function shotInPlaceOf(at: number, shots: Shot[]): string | null {
  const s = shots[Math.min(at, shots.length - 1)];
  return s ? String(s.id) : null;
}

// onDelete: the Walkthrough holds a shot's delete until Save instead of deleting it from the film.
export function CardX({ kind, id, onDelete }: { kind: CardKind; id: ItemId; onDelete?: () => void }) {
  const remove = () => {
    if (onDelete) return onDelete();
    const it = itemOf(kind, id);
    if (!it) return;
    if (kind === "loc") deleteSetting(it as Location);
    else deleteShot(it as Shot);
  };
  return (
    <button className="card-x" onClick={remove} aria-label="Delete" title="Delete">
      ✕
    </button>
  );
}
