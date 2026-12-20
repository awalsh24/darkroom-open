// File names for the pictures a Gemini kit saves: the item, "gemini", the place in the order (01, 02, …) and
// the picture's label, so a Downloads folder sorted by name lists them in the order Gemini needs them.

export interface KitPicture {
  label: string;
  file: string;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");

// "kf:3" → "shot-3", "end:3" → "shot-3-end", "fix:kf:3" → "shot-3-fix", "loc:room" → "room", "sheet:kid" → "sheet-kid".
export function kitPrefix(kitKey: string): string {
  const parts = kitKey.split(":"),
    fix = parts[0] === "fix",
    [kind, ...rest] = fix ? parts.slice(1) : parts,
    id = slug(rest.join(":")) || "item";
  const base = kind === "kf" ? `shot-${id}` : kind === "end" ? `shot-${id}-end` : kind === "loc" ? id : `${kind}-${id}`;
  return fix ? `${base}-fix` : base;
}

const extOf = (file: string) => /\.[a-z0-9]{1,5}$/i.exec(file)?.[0].toLowerCase() || ".png";

// The saved name of the picture at place i (from 0) of total, e.g. "shot-3-gemini-01-room.png".
export function kitFileName(kitKey: string, i: number, total: number, pic: KitPicture): string {
  const width = Math.max(2, String(total).length),
    n = String(i + 1).padStart(width, "0");
  return `${kitPrefix(kitKey)}-gemini-${n}-${slug(pic.label) || "picture"}${extOf(pic.file)}`;
}
