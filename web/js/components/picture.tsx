// What every picture editor shares (moved from the old frame card): the price of one image, and the warning on
// a picture that isn't the film's shape.
import { shapeMismatch, sizeOf } from "/shared/format.js";
import { P, state } from "../store.js";
import type { Frame } from "../../../shared/types.js";

const DEFAULT_IMAGE_RATE = 0.034;
export const imageRate = (): number => state.health?.rates.image || DEFAULT_IMAGE_RATE;

function ShapeWarnText({ bad, wantLabel }: { bad: string; wantLabel: string }) {
  return (
    <div className="warn shape-warn" role="status">
      <b>
        This picture is {bad}; {wantLabel}.
      </b>{" "}
      Anything drawn on it gets cropped or reframed. Remake it: Copy prompt into a new Gemini chat (the prompt ends with
      the frame format), or Generate here.
    </div>
  );
}

// An uploaded picture whose shape isn't the film's (a landscape valley approved in a vertical film).
export function ShapeWarn({ frame }: { frame: Frame }) {
  const bad = frame.file && shapeMismatch(P(), frame.dims);
  return bad ? <ShapeWarnText bad={bad} wantLabel={`the film is ${sizeOf(P()).label}`} /> : null;
}

// A character or prop sheet: always 16:9, whatever the film's own format.
export function SheetShapeWarn({ file, dims }: { file: string | null; dims?: { w: number; h: number } | null }) {
  const bad = file && shapeMismatch({ format: "16:9" }, dims);
  return bad ? <ShapeWarnText bad={bad} wantLabel="a sheet is always 16:9" /> : null;
}
