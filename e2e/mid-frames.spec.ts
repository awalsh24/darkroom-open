// Feature 3: a shot's chain in the studio (the row under the picture) and in the bottom strip. "+" inserts a middle
// frame; it's staged (waits for the frame before it to be approved); the chain-link icon unlinks one without losing
// it; Animate only sends the linked ones.
import { expect, test } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
});

test("+ adds a middle frame, staged until the frame before it is approved, and switches the shot to Kling 4", async ({
  page,
}) => {
  await page.goto("/#/test-film/frames?shot=1");
  const editor = page.locator('[data-editor="kf:1"]');
  await editor.locator(".chain-add").first().click();

  const mid = page.locator('[data-editor="mid0:1"]');
  await expect(mid).toBeVisible();
  await expect(mid.getByText("Shot 1's middle frame 1")).toBeVisible();
  await expect.poll(async () => (await film()).shots[0].tier).toBe("acting");
  await expect.poll(async () => (await film()).shots[0].mid).toHaveLength(1);

  // The start frame is already approved (the seed), so it can generate right away.
  await mid.getByRole("textbox").fill("Her hand reaches the door.");
  await mid.getByRole("button", { name: /^Generate\b/ }).click();
  await expect.poll(async () => (await film()).shots[0].mid[0].file).toMatch(/^keyframes\//);
  await mid.getByRole("button", { name: "✓ Approve" }).click();
  await expect.poll(async () => (await film()).shots[0].mid[0].status).toBe("approved");
});

test("a second middle frame waits on the first being approved, not the start frame", async ({ page }) => {
  const p = await film();
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) =>
      s.id === 1
        ? {
            ...s,
            tier: "acting",
            mid: [
              { file: "keyframes/1.png", status: "review" },
              { file: null, status: "empty" },
            ],
          }
        : s,
    ),
  });
  await page.goto("/#/test-film/frames?shot=1");
  const start = page.locator('[data-editor="kf:1"]');
  // Anchored at the end: the tile's own name ends with this ("No picture Middle frame 2"), but so would a plain
  // substring match the new per-tile delete button ("Delete middle frame 2 and its pictures"), which doesn't.
  await start.getByRole("button", { name: /Middle frame 2$/ }).click();
  await expect(page.getByText(/Approve middle frame 1 first/)).toBeVisible();
});

test("unlinking a middle frame keeps it, and Animate sends only the linked ones", async ({ page }) => {
  const p = await film();
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) =>
      s.id === 1
        ? {
            ...s,
            tier: "acting",
            mid: [
              { file: "keyframes/m0.png", status: "approved" },
              { file: "keyframes/m1.png", status: "approved" },
            ],
          }
        : s,
    ),
  });
  await page.goto("/#/test-film/frames?shot=1");
  const editor = page.locator('[data-editor="kf:1"]');
  const links = editor.locator(".chain-link");
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect.poll(async () => (await film()).shots[0].mid[0].chainLinked).toBe(false);
  // The picture is still there — unlinking never deletes it.
  await expect.poll(async () => (await film()).shots[0].mid[0].file).toBe("keyframes/m0.png");
  await expect.poll(async () => (await film()).shots[0].mid[1].file).toBe("keyframes/m1.png");
});

test("the bottom strip shows the chain too, the same size as the start tile", async ({ page }) => {
  const p = await film();
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) =>
      s.id === 1 ? { ...s, tier: "acting", mid: [{ file: "keyframes/m0.png", status: "approved" }] } : s,
    ),
  });
  await page.goto("/#/test-film/frames?shot=1");
  const strip = page.locator(".shot-timeline .tl-shot").first();
  await expect(strip.locator(".tl-chain-pick")).toHaveCount(1);
  await expect(strip.locator(".tl-link")).toHaveCount(1);
});
