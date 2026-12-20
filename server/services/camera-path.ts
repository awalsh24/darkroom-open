// A shot's camera field, sent as real values instead of prose, for a model whose cameraControl is
// "path" (today, only MiniMax H3 Max Camera Controls, server/config.ts "camera"). Pure; no I/O; no provider call.
//
// Only the moves an earlier paid research effort's re-fetch of fal's own pages verified are wired: free_camera_preset's documented values (truck_left/right, pedestal_up/down,
// dolly_in/out, pan_left/right, tilt_up/down, roll_left/right, s_curve_forward). Orbit, crane and handheld are not —
// that research's own clips for orbit and crane used camera_trajectory (ordered azimuth/elevation/distance keyframes),
// a different field, and no real request here has verified numbers for it (that script lived outside this
// repo). Guessing those numbers would be exactly the band-aid this feature's rules forbid, so cameraPreset refuses
// them plainly instead, naming what's missing, rather than sending a value nobody has checked.
import { HttpError } from "../lib/http.js";
import type { CameraMove, CameraMoveType } from "../../shared/types.js";

type PresetBuilder = (direction?: string) => string | null;

const PRESET: Partial<Record<CameraMoveType, PresetBuilder>> = {
  push: () => "dolly_in",
  pull: () => "dolly_out",
  pan: d => (d === "left" || d === "right" ? `pan_${d}` : null),
  tilt: d => (d === "up" || d === "down" ? `tilt_${d}` : null),
  truck: d => (d === "left" || d === "right" ? `truck_${d}` : null),
  pedestal: d => (d === "up" || d === "down" ? `pedestal_${d}` : null),
  roll: d => (d === "left" || d === "right" ? `roll_${d}` : null),
};

// The move types H3 Max's path control can take today, for the plan check to name as the alternative (shots.ts) —
// one list, so it can never drift from the builder below.
export const H3MAX_MOVES = new Set<CameraMoveType>(Object.keys(PRESET) as CameraMoveType[]);

// The free_camera_preset value for a shot's camera move, or a clear refusal naming what Darkroom hasn't verified —
// never a guessed trajectory.
export function cameraPreset(camera: Pick<CameraMove, "type" | "direction">): string {
  const build = PRESET[camera.type];
  const preset = build ? build(camera.direction) : null;
  if (preset) return preset;
  const named = camera.direction ? `${camera.type} ${camera.direction}` : camera.type;
  throw new HttpError(
    409,
    `H3 Max's path control can't send "${named}" yet: push, pull, pan, tilt, truck, pedestal and roll are wired ` +
      `(pan/tilt/truck/pedestal/roll each need a direction). Orbit, crane and handheld need real verification first ` +
      `(docs/features/4-director-camera-control.md) — switch this shot off the camera tier, or pick a different move.`,
  );
}
