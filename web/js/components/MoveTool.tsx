// Move something inside a picture: click it (or type a word) to find it, drag it to where it goes, a corner handle
// to scale it. Modeled on crop.ts: a full-screen overlay, resolved by a Promise, Esc or Cancel closes it with null.
// Unlike crop, finding the thing is a round trip to the server (SAM 3, run live on the click — cheap, no lock), so
// there's a "pick" step before the "place" step. The server does every real pixel edit (erase, place, blend); this
// only collects where the user wants things and shows what was found. Reuses crop's own CSS classes (crop-ov,
// crop-dlg, crop-stage, crop-box, crop-h, crop-bar, crop-btns, the shared .btn/.inp/.note) rather than adding new
// stylesheet rules.
type Drag = { mode: "move"; dx: number; dy: number } | { mode: "size"; sx: number; sy: number; ax: number; ay: number };

export interface MoveBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface MoveSegment {
  maskFile: string;
  maskUrl: string;
  box: MoveBox;
}
export interface MoveApply {
  maskFile: string;
  place: { x: number; y: number; scale: number };
  blend: boolean;
}

const BUSY_VARIANCE = 700; // empirical: an open floor or wall sits well under this; texture, edges and objects don't

export function openMoveTool(
  src: string,
  segment: (sel: { point?: { x: number; y: number }; word?: string }) => Promise<MoveSegment | null>,
) {
  return new Promise<MoveApply | null>((resolve, reject) => {
    const ov = document.createElement("div");
    ov.className = "crop-ov";
    ov.innerHTML = `<div class="crop-dlg" role="dialog" aria-modal="true" aria-label="Move something in this picture">
      <div class="crop-stage">
        <img class="crop-img" alt="Picture to move something in">
        <img class="move-mask" alt="" style="position:absolute;inset:0;width:100%;height:100%;opacity:0;pointer-events:none;mix-blend-mode:screen;filter:brightness(2) saturate(0) sepia(1) hue-rotate(80deg)">
        <div class="crop-box move-box" style="display:none">${["nw", "ne", "sw", "se"]
          .map(h => `<span class="crop-h crop-${h}" data-h="${h}"></span>`)
          .join("")}</div>
      </div>
      <div class="crop-bar">
        <span class="note move-note">Click the thing to move, or type a word for it.</span>
        <span class="crop-btns move-pick-btns">
          <input class="inp move-word" type="text" placeholder="e.g. the lamp" style="width:150px">
          <button class="btn sm ghost" data-c="cancel">Cancel</button>
        </span>
        <span class="crop-btns move-place-btns" style="display:none">
          <button class="btn sm ghost" data-c="light">Match light: On</button>
          <button class="btn sm ghost" data-c="cancel">Cancel</button>
          <button class="btn sm primary" data-c="apply">Apply</button>
        </span>
      </div>
    </div>`;
    document.body.appendChild(ov);

    const img = ov.querySelector(".crop-img") as HTMLImageElement,
      maskImg = ov.querySelector(".move-mask") as HTMLImageElement,
      box = ov.querySelector(".move-box") as HTMLElement,
      note = ov.querySelector(".move-note") as HTMLElement,
      wordInput = ov.querySelector(".move-word") as HTMLInputElement,
      pickBtns = ov.querySelector(".move-pick-btns") as HTMLElement,
      placeBtns = ov.querySelector(".move-place-btns") as HTMLElement,
      lightBtn = ov.querySelector('[data-c="light"]') as HTMLButtonElement;

    let W = 0,
      H = 0,
      picking = false,
      blend = true; // Match light is on by default
    let found: MoveSegment | null = null;
    let r = { x: 0, y: 0, w: 0, h: 0 }; // the destination box, in screen pixels (like crop's own r)
    let origRatio = 1;
    let drag: Drag | null = null;
    let warnEl: HTMLElement | null = null;

    const close = (v: MoveApply | null) => {
      document.removeEventListener("keydown", onKey);
      ov.remove();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(null);
    };
    document.addEventListener("keydown", onKey);

    img.onload = () => {
      W = img.clientWidth;
      H = img.clientHeight;
    };
    img.onerror = () => {
      ov.remove();
      document.removeEventListener("keydown", onKey);
      reject(new Error("Couldn't load the picture to move something in."));
    };
    img.src = src;

    const draw = () =>
      Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    const pt = (e: PointerEvent) => {
      const b = img.getBoundingClientRect();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };

    async function pick(sel: { point?: { x: number; y: number }; word?: string }) {
      if (picking || !W || found) return;
      picking = true;
      note.textContent = "Finding that…";
      try {
        const s = await segment(sel);
        if (!s) {
          note.textContent = "Couldn't pick that out. Try clicking the middle of it, or a bigger part.";
          return;
        }
        found = s;
        origRatio = s.box.w / s.box.h || 1;
        r = { x: s.box.x * W, y: s.box.y * H, w: s.box.w * W, h: s.box.h * H };
        maskImg.src = s.maskUrl;
        maskImg.style.opacity = "0.35";
        box.style.display = "block";
        pickBtns.style.display = "none";
        placeBtns.style.display = "flex";
        note.textContent = "Drag it to where it goes; the corner handle resizes it.";
        draw();
      } catch (e) {
        note.textContent = e instanceof Error ? e.message : "Couldn't find that. Try again.";
      } finally {
        picking = false;
      }
    }

    img.addEventListener("click", e => {
      if (found) return;
      const p = pt(e);
      void pick({ point: { x: p.x / W, y: p.y / H } });
    });
    wordInput.addEventListener("keydown", e => {
      if (e.key === "Enter" && wordInput.value.trim()) void pick({ word: wordInput.value.trim() });
    });
    wordInput.addEventListener("click", e => e.stopPropagation());

    box.addEventListener("pointerdown", e => {
      e.preventDefault();
      box.setPointerCapture(e.pointerId);
      const p = pt(e),
        h = (e.target as HTMLElement).dataset.h;
      drag = h
        ? {
            mode: "size",
            sx: h.includes("e") ? 1 : -1,
            sy: h.includes("s") ? 1 : -1,
            ax: h.includes("e") ? r.x : r.x + r.w,
            ay: h.includes("s") ? r.y : r.y + r.h,
          }
        : { mode: "move", dx: p.x - r.x, dy: p.y - r.y };
    });
    box.addEventListener("pointermove", e => {
      if (!drag || !found) return;
      const p = pt(e);
      if (drag.mode === "move") {
        r.x = Math.min(Math.max(0, p.x - drag.dx), W - r.w);
        r.y = Math.min(Math.max(0, p.y - drag.dy), H - r.h);
      } else {
        const { sx, sy, ax, ay } = drag;
        const maxW = sx > 0 ? W - ax : ax,
          maxH = sy > 0 ? H - ay : ay;
        const w = Math.max(16, Math.min(sx * (p.x - ax), maxW, maxH * origRatio)),
          h = w / origRatio;
        r = { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
      }
      draw();
      warnIfBusy();
    });
    box.addEventListener("pointerup", () => {
      drag = null;
    });

    // A rough, client-only "is this spot already full of something?" check (the film's own decision: warn, never
    // block). It samples the picture's own pixels under the destination box and flags a lot of local variance —
    // edges, texture, another object — which an open floor or wall rarely has. Never stops Apply; a canvas read
    // that fails (a cross-origin picture) just skips the check instead.
    function warnIfBusy() {
      if (!found || !img.naturalWidth) return;
      try {
        const k = img.naturalWidth / W;
        const sx = Math.round(r.x * k),
          sy = Math.round(r.y * k),
          sw = Math.max(1, Math.round(r.w * k)),
          sh = Math.max(1, Math.round(r.h * k));
        const step = Math.max(1, Math.round(Math.max(sw, sh) / 48));
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.ceil(sw / step));
        cv.height = Math.max(1, Math.ceil(sh / step));
        const ctx = cv.getContext("2d") as CanvasRenderingContext2D;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
        const { data } = ctx.getImageData(0, 0, cv.width, cv.height);
        let sum = 0,
          sumSq = 0,
          n = 0;
        for (let i = 0; i < data.length; i += 4) {
          const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          sum += l;
          sumSq += l * l;
          n++;
        }
        const mean = sum / n;
        setBusy(sumSq / n - mean * mean > BUSY_VARIANCE);
      } catch {
        setBusy(false);
      }
    }
    function setBusy(busy: boolean) {
      if (busy && !warnEl) {
        warnEl = document.createElement("div");
        warnEl.className = "note";
        warnEl.style.color = "#e8a33d";
        warnEl.textContent = "This spot has something in it already. You can still Apply — check the result.";
        note.after(warnEl);
      } else if (!busy && warnEl) {
        warnEl.remove();
        warnEl = null;
      }
    }

    ov.addEventListener("click", e => {
      const c = (e.target as HTMLElement).dataset.c;
      if (c === "cancel" || e.target === ov) return close(null);
      if (c === "light") {
        blend = !blend;
        lightBtn.textContent = `Match light: ${blend ? "On" : "Off"}`;
        return;
      }
      if (c !== "apply" || !found) return;
      close({ maskFile: found.maskFile, place: { x: r.x / W, y: r.y / H, scale: r.w / W / found.box.w }, blend });
    });
  });
}
