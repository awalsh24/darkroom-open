// "Do them all" buttons show they're working from the click on: a spinner with progress, no second click, and each
// shot's dot on the strip turns to working as its own job starts. The server's answers are held back here, so every
// in-between state can be seen.
import { expect, test, type Page, type Route } from "@playwright/test";
import seed, { emptyShot, film, writeFilm } from "./seed.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();
const dot = (page: Page, shot: number, which: "frame" | "clip") =>
  page
    .locator(".shot-timeline .tl-shot")
    .nth(shot)
    .locator(".sdot")
    .nth(which === "frame" ? 0 : 1);

// Requests matching `url` wait until released, in the order they arrived.
async function hold(page: Page, url: string) {
  const held: Route[] = [];
  await page.route(url, r => {
    held.push(r);
  });
  return {
    count: () => held.length,
    release: async () => {
      const r = held.shift();
      if (r) await r.continue();
    },
  };
}

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
});

test("Generate remaining clips shows each start, then the clips being made", async ({ page }) => {
  // Shots 3, 4 and 5 are ready to animate.
  const p = await film();
  await writeFilm({ ...p, shots: [...p.shots, { ...p.shots[2], id: 5, label: "Shot 5" }] });
  await page.goto("/#/test-film/story");
  await step(page, "Animate");
  const starts = await hold(page, "**/clips/*/generate");
  await page.locator(".page-bar .btn", { hasText: "Generate 3 remaining clips" }).click();
  await page.locator(".confirm .btn.primary").click();

  const button = page.locator(".page-bar .actions .btn[aria-busy]");
  await expect(button).toHaveText("Starting 1 of 3…");
  await expect(button).toBeDisabled();
  await expect(button.locator(".spin")).toBeVisible();
  await expect(page.locator(".page-bar .btn", { hasText: "remaining clip" })).toHaveCount(0);
  await expect.poll(starts.count).toBe(1);
  await expect(dot(page, 2, "clip")).toHaveClass(/s-working/);
  await expect(dot(page, 3, "clip")).not.toHaveClass(/s-working/);
  await button.screenshot({ path: "test-results/generate-all-working.png" });

  await starts.release();
  await expect(button).toHaveText("Starting 2 of 3…");
  await expect(dot(page, 3, "clip")).toHaveClass(/s-working/);
  await expect(dot(page, 4, "clip")).not.toHaveClass(/s-working/);
  await expect(dot(page, 2, "clip")).toHaveClass(/s-working/);
  // The label updates (begin()) before the next request is actually sent - it waits behind this one's own save
  // flushing first (store.ts act()) - so wait for it to really be held, the same guard already used for the first
  // one above, instead of assuming the label text means it's already there to release.
  await expect.poll(starts.count).toBe(1);

  // The last one starting means all have: from here it counts the clips still being made (test clips finish fast).
  await starts.release();
  await expect(button).toHaveText(/Making [1-3]…$/);
  await expect(dot(page, 4, "clip")).toHaveClass(/s-working/);
  await expect(button).toBeDisabled();
  await expect.poll(starts.count).toBe(1);
  await starts.release();
  await page.unroute("**/clips/*/generate");

  // When every clip is back for review, the button goes away.
  await expect(button).toHaveCount(0, { timeout: 20000 });
  await expect
    .poll(async () => (await film()).shots.filter((s: { clip: { file: string } }) => s.clip.file).length)
    .toBe(4);
});

test("Fill empty frames shows each start, then the frames being made", async ({ page }) => {
  const p = await film();
  await writeFilm({ ...p, shots: [...p.shots, ...[5, 6, 7, 8].map(id => emptyShot(id, {}))] });
  await page.goto("/#/test-film/story");
  await step(page, "Frames");
  const draws = await hold(page, "**/frames/kf/*/generate");
  await page.getByRole("button", { name: /^Generate 4 empty/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Generate 4" }).click();

  // Three are drawn at a time: the fourth waits for a free place.
  const button = page.locator(".studio-bulk button[aria-busy]");
  await expect(button).toHaveText("Starting 3 of 4…");
  await expect(button).toBeDisabled();
  await expect.poll(draws.count).toBe(3);
  for (const i of [4, 5, 6]) await expect(dot(page, i, "frame")).toHaveClass(/s-working/);
  await expect(dot(page, 7, "frame")).not.toHaveClass(/s-working/);
  await button.screenshot({ path: "test-results/fill-all-working.png" });

  await draws.release();
  await expect(button).toHaveText(/Making [1-3]…$/);
  await expect(dot(page, 7, "frame")).toHaveClass(/s-working/);
  await expect(button).toBeDisabled();
  await expect.poll(draws.count).toBe(3);
  for (let i = 0; i < 3; i++) await draws.release();
  await page.unroute("**/frames/kf/*/generate");

  await expect(button).toHaveCount(0, { timeout: 20000 });
  await expect(page.getByRole("button", { name: /^Generate \d+ empty/ })).toHaveCount(0);
  await expect
    .poll(async () => (await film()).shots.filter((s: { frame: { file: string } }) => s.frame.file).length)
    .toBe(8);
});
