// The test film: real picture and clip files, and a shot in each state the pages care about.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { E2E_ROOT } from "./env.js";
import { listFilmRows, readFilmDoc, removeFilmRows, replaceFilmDoc } from "./store.js";
import { mockImage } from "../server/providers/mock.js";

const ROOT = E2E_ROOT,
  ID = "test-film",
  ASSETS = path.join(ROOT, ID, "assets");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const film = async (): Promise<any> => await readFilmDoc(ID);
// Change the test film before the page loads it (a test's own extra shot, without changing every test's film).
export const writeFilm = (p: object) => replaceFilmDoc({ ...p, id: ID });
export const emptyShot = (id: number, extra: object) => shot(id, { frame: frame(null, "empty"), ...extra });

const frame = (file: string | null, status = "approved") => ({
  file,
  status,
  versions: file ? [{ file }] : [],
  gen: file ? 1 : 0,
});
const clip = (file: string | null = null, status = file ? "review" : "empty") => ({
  file,
  status,
  takes: file ? [{ file, label: "Test", cost: 0.2 }] : [],
});
const shot = (id: number, extra: object) => ({
  id,
  label: `Shot ${id}`,
  prompt: `Camera at eye level, looking level, subject on the left, shot ${id}.`,
  motion: "He turns. The camera stays locked off. He stops.",
  tier: "hero",
  dur: 3,
  loc: "room",
  noChar: true,
  frame: frame(`keyframes/${id}.png`),
  clip: clip(),
  ...extra,
});

// The database file stays: the test server has it open. Everything else in the folder is started fresh.
export default async function seed() {
  fs.mkdirSync(ROOT, { recursive: true });
  for (const d of fs.readdirSync(ROOT))
    if (d !== "_data") fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
  // Every film the last test left, not only the test film: a film one test made ("Other film") would otherwise still
  // be there on the next run, and making it again is refused.
  for (const f of await listFilmRows()) await removeFilmRows(f.id);
  fs.mkdirSync(path.join(ASSETS, "keyframes"), { recursive: true });
  fs.mkdirSync(path.join(ASSETS, "clips"), { recursive: true });
  fs.mkdirSync(path.join(ASSETS, "settings"), { recursive: true });
  const png = path.join(ASSETS, "settings", "room.png"),
    mp4 = path.join(ASSETS, "clips", "a.mp4");
  // The same mockImage() the server's own mock provider uses for a generated frame (server/providers/mock.ts), so
  // this fixture can never again drift below MIN_CLIP_FRAME_PX the way the old hand-rolled 320x180 ffmpeg still did.
  fs.writeFileSync(png, mockImage());
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=orange:s=640x360:r=10", "-t", "4", "-pix_fmt", "yuv420p", mp4,
  ]); // prettier-ignore
  for (let id = 1; id <= 4; id++) fs.copyFileSync(png, path.join(ASSETS, "keyframes", `${id}.png`));
  const project = {
    id: ID,
    title: "Test film",
    format: "16:9",
    script: "Hello there, world.",
    motionStyle: "Flat ink.",
    budget: 15,
    locations: [{ id: "room", name: "Room", prompt: "A room.", still: frame("settings/room.png") }],
    shots: [
      shot(1, { clip: clip("clips/a.mp4"), vo: 'HERO: "Hello there."' }),
      shot(2, { frame: frame("keyframes/2.png", "review") }),
      shot(3, {}),
      shot(4, {}),
    ],
    ui: { step: 0, max: 6, stepsV: 6 },
  };
  await replaceFilmDoc(project);
}
