// Run with: npm test
// Posting is public, so these run the real posting code in test mode (nothing reaches Buffer or Cloudinary) against
// a throwaway folder. A retry must never post the same video twice.
import { film } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { assetPath, loadProject, mutate } from "../server/services/projects.js";
import { askedToRetry, refresh, retryPlatform, start } from "../server/services/publish.js";
import { fileToPost, inspect, verticalForShorts } from "../server/services/postcopy.js";
import { hasFfmpeg } from "../server/services/exporter.js";

const noFfmpeg = !hasFfmpeg() && "needs ffmpeg";

// A short real video of the given shape, so the copy is made from an actual file.
function video(id, rel, w, h) {
  const out = assetPath(id, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=${w}x${h}:rate=10`, "-f", "lavfi", "-i", "sine=frequency=440",
    "-t", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out,
  ]); // prettier-ignore
  return rel;
}

const captions = { tiktok: "Hi", instagram: "Hi", youtubeTitle: "Title", youtubeDescription: "Words" };
async function readyFilm(w, h) {
  const id = await film({ captions, shots: [] });
  const file = video(id, "final/film.mp4", w, h);
  return { id, file };
}
const postOf = async id => (await loadProject(id)).posts.at(-1);
async function settled(id) {
  for (let i = 0; i < 600 && (await postOf(id)).stage; i++) await new Promise(r => setTimeout(r, 25));
  return await postOf(id);
}

// ---------- when to retry ----------
test("Buffer's own 'please retry' failure is retried", () => {
  assert.ok(
    askedToRetry("An unknown error has occurred. Please retry the post again, and get in touch if this persists."),
  );
});

test("a timeout is never retried, because the post may already be up", () => {
  assert.ok(
    !askedToRetry("Buffer didn't answer in time. Check Buffer before posting again, so nothing goes up twice."),
  );
});

test("a post Buffer refuses for a real reason isn't retried", () => {
  assert.ok(
    !askedToRetry("Buffer (youtube): Invalid post: Video must be vertical (portrait orientation) for YouTube Shorts."),
  );
});

// ---------- the copy that gets posted ----------
test("every post goes out as a clean copy with nothing from the editor left in it", { skip: noFfmpeg }, async () => {
  const { id, file } = await readyFilm(640, 360);
  const src = assetPath(id, file);
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-i",
    src,
    "-c",
    "copy",
    "-metadata",
    "comment=Made with CapCut",
    "-metadata",
    "encoder=CapCut",
    src + ".tagged.mp4",
  ]);
  fs.renameSync(src + ".tagged.mp4", src);
  const { file: sent, copied } = await fileToPost(src);
  assert.ok(copied);
  assert.notEqual(sent, src, "the original is never changed");
  const tags = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format_tags:stream_tags", "-of", "json", sent],
    { encoding: "utf8" },
  );
  assert.doesNotMatch(tags, /CapCut/i);
  assert.ok(inspect(sent).audio, "the sound is kept");
});

// ---------- the vertical copy for YouTube ----------
test("a wide film gets a full-size vertical copy for YouTube Shorts", { skip: noFfmpeg }, async () => {
  const { id, file } = await readyFilm(640, 360);
  const copy = await verticalForShorts(assetPath(id, file));
  const info = inspect(copy);
  assert.deepEqual([info.w, info.h], [1080, 1920]);
  assert.ok(info.audio, "the sound is kept");
});

test("a vertical film needs no copy", { skip: noFfmpeg }, async () => {
  const { id, file } = await readyFilm(360, 640);
  assert.equal(await verticalForShorts(assetPath(id, file)), null);
});

test(
  "posting a wide film sends YouTube the vertical copy and the others the original",
  { skip: noFfmpeg },
  async () => {
    const { id, file } = await readyFilm(640, 360);
    await mutate(id, p => {
      p.final = { file, name: "film.mp4", bytes: 1, seconds: 2, at: "" };
    });
    await start(id, { platforms: ["tiktok", "youtube"] });
    const post = await settled(id);
    assert.ok(post.youtubeMedia?.url, "the vertical copy is hosted");
    assert.notEqual(post.youtubeMedia.url, post.media.url);
    assert.equal(post.results.youtube.state, "working");
    assert.equal(post.results.tiktok.state, "working");
    await refresh(id, post.id);
    const done = await postOf(id);
    assert.equal(done.status, "done");
    assert.ok(done.media.deleted && done.youtubeMedia.deleted, "both hosted copies are taken down once it's up");
  },
);

// ---------- retrying ----------
async function failedPost(state, extra = {}) {
  const { id, file } = await readyFilm(360, 640);
  await mutate(id, p => {
    p.final = { file, name: "film.mp4", bytes: 1, seconds: 2, at: "" };
    p.posts = [
      {
        id: "post-1",
        at: "",
        file,
        status: "posting",
        platforms: ["tiktok", "instagram"],
        captions,
        media: { publicId: "hosted", url: "https://hosted/video.mp4" },
        results: { tiktok: { state: "done" }, instagram: { ...state } },
        ...extra,
      },
    ];
  });
  return id;
}

test("when Buffer asks for a retry, Darkroom sends that platform once more by itself", async () => {
  const id = await failedPost({ state: "working", bufferId: "mock-fail-1" });
  await refresh(id, "post-1");
  const r = (await postOf(id)).results.instagram;
  assert.equal(r.state, "working");
  assert.ok(r.bufferId && r.bufferId !== "mock-fail-1", "a new post was made");
  assert.equal(r.autoRetried, true);
  assert.equal((await postOf(id)).results.tiktok.state, "done", "the platform that worked is left alone");
});

test("the automatic retry happens once, never twice", async () => {
  const id = await failedPost({ state: "working", bufferId: "mock-fail-2", autoRetried: true });
  await refresh(id, "post-1");
  const r = (await postOf(id)).results.instagram;
  assert.equal(r.state, "failed");
  assert.match(r.error, /retry/);
  assert.equal((await postOf(id)).status, "partial");
});

test("the Retry button sends one failed platform again, hosting the video again if it was taken down", async () => {
  const id = await failedPost(
    { state: "failed", error: "No." },
    { status: "partial", media: { publicId: "old", deleted: true } },
  );
  await retryPlatform(id, "post-1", "instagram");
  const post = await postOf(id);
  assert.equal(post.results.instagram.state, "working");
  assert.ok(post.media.url && !post.media.deleted, "hosted again");
  assert.equal(post.results.tiktok.state, "done");
});

test("a platform that isn't marked failed can't be sent again by hand", async () => {
  const id = await failedPost({ state: "failed" });
  await assert.rejects(retryPlatform(id, "post-1", "tiktok"), e => e.status === 409);
  await assert.rejects(retryPlatform(id, "post-1", "youtube"), e => e.status === 404);
});
