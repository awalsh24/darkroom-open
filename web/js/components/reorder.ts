// Drag to reorder. Key frame cards show a grip bar at the top on hover.
// - Dragging a key frame moves that shot. Dragging a setting only rearranges the settings list: settings are reference
//   pictures, so they never move shots.
import { settingsInOrder, moveSetting } from "/shared/frames.js";
import { toast } from "../util.js";
import { P, edit, render } from "../store.js";
import { moveIds } from "../workspace/walkDraft.js";
import { holdMove } from "../workspace/walkHold.js";
import type { Film, ItemId, Shot } from "../../../shared/types.js";

const shotIdx = (id: ItemId) => P().shots.findIndex(s => String(s.id) === String(id));

// Move the shots `ids` (kept in their order) to just before (or after) the shot `targetId`.
function moveShots(ids: string[], targetId: string, after: boolean) {
  const p = P(),
    shots = moveIds(p.shots, ids, targetId, after);
  if (!shots) return;
  edit(
    () => {
      p.shots = shots;
    },
    { rerender: true },
  );
}

const split = (k: string) => {
  const i = k.indexOf(":");
  return [k.slice(0, i), k.slice(i + 1)];
};

// held: dropped on a Walkthrough card, so the move waits for its Save.
function drop(src: string, dst: string, after: boolean, held: boolean) {
  const [sk, sid] = split(src),
    [dk, did] = split(dst);
  if (sk === "kf" && dk === "kf") return held ? holdMove(sid, did, after) : moveShots([sid], did, after);
  if (sk === "loc" && dk === "loc")
    edit(
      p => {
        p.ui.settingsOrder = moveSetting(
          settingsInOrder(p).map(l => l.id),
          sid,
          did,
          after,
        );
      },
      { rerender: true },
    );
}

// A new frame never reuses the number of one that was deleted (deleted numbers stay deleted for plans).
const nextShotId = (p: Film) =>
  Math.max(
    0,
    ...p.shots.map(s => Number(s.id) || 0),
    ...((p.removed && p.removed.shots) || []).map(Number).filter(Boolean),
  ) + 1;
const blankFrame = () => ({ file: null, status: "empty", versions: [] });
// A complete empty shot, the same shape the server gives every shot, so the page can show it before the save returns.
export const newShot = (p: Film, loc: string | null) =>
  ({
    id: nextShotId(p),
    label: "New shot",
    vo: "",
    action: "",
    cam: "",
    ends: "",
    loc,
    tier: "standard",
    dur: 3,
    prompt: "",
    motion: "",
    base: null,
    endFrame: "none",
    endPrompt: "",
    noChar: false,
    refs: [],
    props: [],
    chars: [],
    endChars: [],
    frame: blankFrame(),
    clip: { file: null, status: "empty", takes: [] },
    end: blankFrame(),
    mid: [],
  }) as unknown as Shot;

// A new frame right after this one, in the same setting; the frames after it renumber. With no id it goes first.
// Returns the new shot's id.
export function addFrame(id: ItemId | null): string | undefined {
  const p = P(),
    first = id === null || id === "",
    i = first ? -1 : shotIdx(id);
  if (!first && i < 0) return;
  const near = first ? p.shots[0] : p.shots[i],
    s = newShot(p, near?.loc || null);
  edit(
    () => {
      p.shots.splice(i + 1, 0, s);
    },
    { rerender: true },
  );
  toast(`Added shot ${i + 2}. The shots after it move down one number.`);
  return String(s.id);
}

// HTML5 drag and drop on the grip bars; the drop side follows the pointer (left/right half in a grid row).
let dragging: string | null = null;
const target = (e: Event) => e.target as HTMLElement;
export function bindReorder() {
  document.addEventListener("dragstart", e => {
    const g = target(e).closest?.("[data-drag]") as HTMLElement | null;
    if (!g || !e.dataTransfer) return;
    dragging = g.dataset.drag || null;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragging || "");
    const card = g.closest(".kf, .tl-shot");
    if (card) {
      e.dataTransfer.setDragImage(card, 20, 20);
      card.classList.add("is-dragging");
    }
  });
  const cardOf = (e: Event) => {
    const c = target(e).closest?.(".kf[data-key], .tl-shot[data-key]") as HTMLElement | null;
    return c && dragging && c.dataset.key?.split(":")[0] === dragging.split(":")[0] ? c : null;
  };
  const clear = () =>
    document
      .querySelectorAll(".drop-before,.drop-after,.is-dragging")
      .forEach(x => x.classList.remove("drop-before", "drop-after", "is-dragging"));
  document.addEventListener("dragover", e => {
    const c = cardOf(e);
    if (!c) return;
    e.preventDefault();
    // Walkthrough cards stack, so there the drop side is above or below.
    const r = c.getBoundingClientRect(),
      after = c.classList.contains("shot-card") ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
    document.querySelectorAll(".drop-before,.drop-after").forEach(x => {
      if (x !== c) x.classList.remove("drop-before", "drop-after");
    });
    c.classList.toggle("drop-after", after);
    c.classList.toggle("drop-before", !after);
  });
  document.addEventListener("drop", e => {
    // The highlighted card, not a fresh lookup from the drop event's own target: right at a tile's trailing edge,
    // the pointer can end up a pixel or two into whatever sits after it (the "+" to insert a shot, the next tile's
    // margin), so e.target there resolves to something cardOf doesn't match - the move would silently do nothing
    // even though the highlight (set by the dragover that just fired) still shows exactly where it's going.
    const c = (document.querySelector(".drop-before,.drop-after") as HTMLElement | null) || cardOf(e);
    if (!c) return;
    e.preventDefault();
    const after = c.classList.contains("drop-after"),
      src = dragging;
    clear();
    dragging = null;
    if (src && src !== c.dataset.key) drop(src, c.dataset.key as string, after, !!c.closest(".walk-over"));
    render();
  });
  document.addEventListener("dragend", () => {
    clear();
    dragging = null;
  });
}
