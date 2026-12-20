// The frame format of a film. Vertical is the default: the films go to TikTok, Reels and Shorts.
// Older projects without a format were made widescreen.
export interface FrameFormat {
  label: string;
  note: string;
  css: string;
  w: number;
  h: number;
}

export const FORMATS: Record<string, FrameFormat> = {
  "9:16": { label: "Vertical 9:16", note: "TikTok, Reels, Shorts", css: "9/16", w: 1080, h: 1920 },
  "16:9": { label: "Wide 16:9", note: "YouTube, film", css: "16/9", w: 1920, h: 1080 },
};
export const DEFAULT_FORMAT = "9:16";
export const formatOf = (p?: { format?: string } | null): string =>
  p && p.format && FORMATS[p.format] ? p.format : "16:9";
export const sizeOf = (p?: { format?: string } | null): FrameFormat => FORMATS[formatOf(p)];

// A picture whose shape doesn't match the film's frame (an upload made at the wrong size): its description, else "".
export function shapeMismatch(p: { format?: string }, dims?: { w: number; h: number } | null): string {
  if (!dims || !dims.w || !dims.h) return "";
  const f = sizeOf(p),
    want = f.w / f.h,
    got = dims.w / dims.h;
  if (Math.abs(got - want) / want < 0.04) return "";
  return `${dims.w}×${dims.h} (${got > 1 ? "landscape" : got < 1 ? "portrait" : "square"})`;
}
