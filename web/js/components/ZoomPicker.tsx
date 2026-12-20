// Push-in by cropping the previous frame: click to center, slider to zoom. The crop is made here
// in the browser and sent with the request, so positions in the new frame are locked to the old one.
import { useRef, useState, type PointerEvent } from "react";
import { baseFile } from "/shared/frames.js";
import { assetUrl, edit, P, shotById } from "../store.js";
import type { Shot } from "../../../shared/types.js";

interface Zoom {
  z: number;
  cx: number;
  cy: number;
}
const zoomOf = (shot: Shot) => ({ z: 3, cx: 0.5, cy: 0.55, ...shot.zoom }) as Zoom;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function zoomRect(z: Zoom) {
  const w = 1 / z.z,
    h = 1 / z.z;
  return { l: clamp(z.cx - w / 2, 0, 1 - w), t: clamp(z.cy - h / 2, 0, 1 - h), w, h };
}

const pc = (v: number) => (v * 100).toFixed(2) + "%";
// Everything outside the box is shaded.
const shade = (r: ReturnType<typeof zoomRect>) =>
  `polygon(0 0,100% 0,100% 100%,0 100%,0 ${pc(r.t)},${pc(r.l)} ${pc(r.t)},${pc(r.l)} ${pc(r.t + r.h)},${pc(r.l + r.w)} ${pc(r.t + r.h)},${pc(r.l + r.w)} ${pc(r.t)},0 ${pc(r.t)})`;

export function ZoomPicker({ shot }: { shot: Shot }) {
  const [, redraw] = useState(0),
    dragging = useRef(false),
    src = baseFile(P(), shot, "zoom");
  if (!src) return null;
  const z = zoomOf(shot),
    r = zoomRect(z);
  // Only this picker redraws while dragging, so the drag stays smooth.
  const change = (zoom: Partial<Zoom>) => {
    edit(() => {
      const s = shotById(shot.id);
      s.zoom = { ...zoomOf(s), ...zoom };
    });
    redraw(n => n + 1);
  };
  const center = (e: PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    change({ cx: clamp((e.clientX - b.left) / b.width, 0, 1), cy: clamp((e.clientY - b.top) / b.height, 0, 1) });
  };
  return (
    <div className="zoomwrap">
      <div
        className="zoompick"
        onPointerDown={e => {
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          center(e);
          e.preventDefault();
        }}
        onPointerMove={e => dragging.current && center(e)}
        onPointerUp={() => {
          dragging.current = false;
        }}
      >
        <img src={assetUrl(src)} alt="" draggable={false} />
        <div className="zshade" style={{ clipPath: shade(r) }}></div>
        <div className="zrect" style={{ left: pc(r.l), top: pc(r.t), width: pc(r.w), height: pc(r.h) }}></div>
      </div>
      <label className="zrow">
        <span>Zoom {z.z.toFixed(1)}×</span>
        <input
          type="range"
          min="1.2"
          max="12"
          step="0.1"
          value={z.z}
          onChange={e => change({ z: Number(e.target.value) })}
          aria-label="Zoom amount"
        />
      </label>
      <p className="note" style={{ margin: 0 }}>
        Click or drag on the picture to center the frame. The box is what the new shot shows. The prompt above says how
        he should look.
      </p>
      <input
        className="inp"
        value={shot.zoomNote || ""}
        onChange={e =>
          edit(
            () => {
              shotById(shot.id).zoomNote = e.target.value;
            },
            { rerender: true },
          )
        }
        placeholder="Optional: one extra instruction for this zoom"
      />
    </div>
  );
}

export async function cropDataUrl(shot: Shot) {
  const src = assetUrl(baseFile(P(), shot, "zoom"));
  const im = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("Could not load the previous frame."));
    i.src = src;
  });
  const r = zoomRect(zoomOf(shot)),
    W = im.naturalWidth,
    H = im.naturalHeight;
  const c = document.createElement("canvas");
  c.width = 1600;
  c.height = Math.round((1600 * H) / W);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  g.imageSmoothingQuality = "high";
  g.drawImage(im, r.l * W, r.t * H, r.w * W, r.h * H, 0, 0, c.width, c.height);
  return c.toDataURL("image/png");
}
