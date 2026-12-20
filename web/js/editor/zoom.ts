// Timeline zoom math, kept pure so it can be tested: how far a wheel event zooms, the limits, the scroll that keeps the
// spot under the pointer fixed, and the gathering of a burst of wheel events into one zoom per animation frame.

export const ZMIN = 8, // pixels per second, zoomed all the way out
  ZMAX = 600; // and all the way in
const RATE = 200; // wheel pixels for the zoom to change by a factor of e
const LINE_PX = 16, // a wheel that scrolls by lines (deltaMode 1)
  PAGE_PX = 400; // or by pages (deltaMode 2)

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
}

export const clampZoom = (pps: number): number => Math.max(ZMIN, Math.min(ZMAX, pps));

// How far one wheel event asks to zoom, in pixels: the larger of the two swipe directions, so ⌘ + a sideways swipe
// zooms as well as an up-and-down one. Pinch arrives as ctrlKey + deltaY and takes the same path.
export function wheelDelta(e: WheelLike): number {
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  return d * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1);
}

// The zoom after `delta` wheel pixels: down or right zooms out, up or left zooms in.
export const zoomStep = (pps: number, delta: number): number => clampZoom(pps * Math.exp(-delta / RATE));

// The scroll that puts time `T` back under a pointer `left` pixels into the timeline at the new zoom.
export const anchorScroll = (T: number, pps: number, left: number): number => Math.max(0, T * pps - left);

// Gathers wheel events and applies them once per frame: the summed delta and the latest pointer position.
export function zoomBatcher(
  apply: (delta: number, clientX: number) => void,
  schedule: (f: () => void) => unknown = requestAnimationFrame,
): (delta: number, clientX: number) => void {
  let delta = 0,
    x = 0,
    queued = false;
  return (d, clientX) => {
    delta += d;
    x = clientX;
    if (queued) return;
    queued = true;
    schedule(() => {
      const sum = delta;
      queued = false;
      delta = 0;
      apply(sum, x);
    });
  };
}
