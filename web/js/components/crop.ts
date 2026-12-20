type Drag = { mode: "move"; dx: number; dy: number } | { mode: "size"; sx: number; sy: number; ax: number; ay: number };

// Crop a picture or a clip to the film's exact frame shape (Gemini pictures with junk in a corner, grid
// panels; later: the same for a clip Darkroom pushed in further than asked). The box's shape is locked to the
// film's ratio, so every crop is exactly 9:16 (or 16:9). Drag the box to move it, drag a corner to resize. start:
// the previous box (fractions of the media) when cropping a crop again from its original. Runs entirely in the
// browser; a picture's crop also draws the result here (canvas), a clip's only returns the box - ffmpeg does the
// actual cropping, server-side, on the whole clip.
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Crop {
  image: string;
  box: Box;
}
interface MediaCrop {
  box: Box;
  natural: { w: number; h: number };
}

// The overlay, the box, and its drag/resize handling - shared by a picture's crop and a clip's. `el` is configured
// (src set, and for a video, muted/loop/playsInline) but not yet in the document; this puts it in the stage itself.
// Resolves to the chosen box, in the media's own pixel fractions, or null when cancelled.
function openCropOverlay(
  el: HTMLImageElement | HTMLVideoElement,
  ratio: number,
  start: Box | null,
  note: string,
): Promise<MediaCrop | null> {
  const isVideo = el instanceof HTMLVideoElement;
  return new Promise<MediaCrop | null>((resolve, reject) => {
    const ov = document.createElement("div");
    ov.className = "crop-ov";
    ov.innerHTML = `<div class="crop-dlg" role="dialog" aria-modal="true" aria-label="Crop the ${isVideo ? "clip" : "picture"}">
      <div class="crop-stage"><div class="crop-box">${["nw", "ne", "sw", "se"].map(h => `<span class="crop-h crop-${h}" data-h="${h}"></span>`).join("")}</div></div>
      <div class="crop-bar"><span class="note">${note}</span>
        <span class="crop-btns"><button class="btn sm ghost" data-c="cancel">Cancel</button><button class="btn sm primary" data-c="save">Save crop</button></span></div></div>`;
    const stage = ov.querySelector(".crop-stage") as HTMLElement,
      box = ov.querySelector(".crop-box") as HTMLElement;
    el.className = "crop-img";
    stage.insertBefore(el, box);
    document.body.appendChild(ov);
    let W = 0,
      H = 0,
      naturalW = 0,
      naturalH = 0,
      r: Box = { x: 0, y: 0, w: 0, h: 0 },
      ready = false,
      drag: Drag | null = null;
    const draw = () =>
      Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    const close = (v: MediaCrop | null) => {
      document.removeEventListener("keydown", onKey);
      ov.remove();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(null);
    };
    document.addEventListener("keydown", onKey);

    const onReady = () => {
      W = el.clientWidth;
      H = el.clientHeight;
      naturalW = isVideo ? (el as HTMLVideoElement).videoWidth : (el as HTMLImageElement).naturalWidth;
      naturalH = isVideo ? (el as HTMLVideoElement).videoHeight : (el as HTMLImageElement).naturalHeight;
      if (start) {
        const w = Math.min(start.w * W, W, H * ratio);
        r = { x: start.x * W, y: start.y * H, w, h: w / ratio };
        r.x = Math.min(Math.max(0, r.x), W - r.w);
        r.y = Math.min(Math.max(0, r.y), H - r.h);
      } else {
        const w = Math.min(W, H * ratio),
          h = w / ratio;
        r = { x: (W - w) / 2, y: (H - h) / 2, w, h };
      }
      ready = true;
      draw();
    };
    const onError = () => {
      ov.remove();
      document.removeEventListener("keydown", onKey);
      reject(new Error(`Couldn't load the ${isVideo ? "clip" : "picture"} to crop.`));
    };
    if (isVideo) {
      el.addEventListener("loadedmetadata", onReady);
      el.addEventListener("error", onError);
    } else {
      (el as HTMLImageElement).onload = onReady;
      (el as HTMLImageElement).onerror = onError;
    }

    const pt = (e: PointerEvent) => {
      const b = el.getBoundingClientRect();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    box.addEventListener("pointerdown", e => {
      e.preventDefault();
      box.setPointerCapture(e.pointerId);
      const p = pt(e),
        h = (e.target as HTMLElement).dataset.h;
      if (!h) {
        drag = { mode: "move", dx: p.x - r.x, dy: p.y - r.y };
        return;
      }
      // Resize from a corner; the opposite corner stays put.
      drag = {
        mode: "size",
        sx: h.includes("e") ? 1 : -1,
        sy: h.includes("s") ? 1 : -1,
        ax: h.includes("e") ? r.x : r.x + r.w,
        ay: h.includes("s") ? r.y : r.y + r.h,
      };
    });
    box.addEventListener("pointermove", e => {
      if (!drag) return;
      const p = pt(e);
      if (drag.mode === "move") {
        r.x = Math.min(Math.max(0, p.x - drag.dx), W - r.w);
        r.y = Math.min(Math.max(0, p.y - drag.dy), H - r.h);
      } else {
        const { sx, sy, ax, ay } = drag;
        const maxW = sx > 0 ? W - ax : ax,
          maxH = sy > 0 ? H - ay : ay;
        const w = Math.max(40, Math.min(sx * (p.x - ax), maxW, maxH * ratio)),
          h = w / ratio;
        r = { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
      }
      draw();
    });
    box.addEventListener("pointerup", () => {
      drag = null;
    });

    ov.addEventListener("click", e => {
      const c = (e.target as HTMLElement).dataset.c;
      if (c === "cancel" || e.target === ov) return close(null);
      if (c !== "save" || !ready) return;
      close({ box: { x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H }, natural: { w: naturalW, h: naturalH } });
    });
  });
}

// Saved at the film's real frame size always, not whatever native pixel size the dragged box happens to
// cover: a tight zoom used to save at that tiny native size, too small to look right anywhere it's used next
// (Animate's own minimum for a clip's start/end frame, server/services/video.ts MIN_CLIP_FRAME_PX, included) - the
// shape was already locked to the ratio, the resolution never was. The canvas scales the source region up or down
// to fit; drawImage does the resampling.
export function cropToFrame(src: string, target: { w: number; h: number }, start: Box | null = null) {
  const ratio = target.w / target.h;
  const img = document.createElement("img");
  img.alt = "Picture to crop";
  img.src = src;
  return openCropOverlay(
    img,
    ratio,
    start,
    "Drag the box to move it, a corner to resize. Its shape is locked to the film's frame.",
  ).then(out => {
    if (!out) return null as Crop | null;
    const { box, natural } = out;
    // From the media's own fractions to its real pixels; the height follows the width so the ratio is exact.
    let sw = Math.round(box.w * natural.w),
      sh = Math.round(sw / ratio);
    const sx = Math.min(Math.round(box.x * natural.w), natural.w - sw),
      sy = Math.min(Math.round(box.y * natural.h), natural.h - sh);
    if (sy < 0) {
      sh = natural.h;
      sw = Math.round(sh * ratio);
    }
    const cv = document.createElement("canvas");
    cv.width = target.w;
    cv.height = target.h;
    (cv.getContext("2d") as CanvasRenderingContext2D).drawImage(
      img,
      Math.max(0, sx),
      Math.max(0, sy),
      sw,
      sh,
      0,
      0,
      target.w,
      target.h,
    );
    return { image: cv.toDataURL("image/png"), box };
  });
}

// A clip's own crop: the same box, drag and lock-to-ratio tool, but the actual crop is ffmpeg's, server-side - a
// canvas can't touch video. Plays muted and looped while the box is positioned, so the crop can be judged against
// the clip's motion, not just its first frame. Resolves to the box (fractions of the clip's own pixels), or null.
export function pickClipBox(src: string, target: { w: number; h: number }, start: Box | null = null) {
  const video = document.createElement("video");
  Object.assign(video, { src, muted: true, loop: true, playsInline: true, autoplay: true });
  return openCropOverlay(
    video,
    target.w / target.h,
    start,
    "Drag the box to move it, a corner to resize. The crop applies to the whole clip.",
  ).then(out => out?.box ?? null);
}
