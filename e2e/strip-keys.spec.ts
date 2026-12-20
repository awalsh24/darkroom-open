// ← and → step through the strip along the bottom on Frames, Animate, Locations and Characters, and do nothing while
// typing in a box.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();
const current = (page: Page) => page.locator(".shot-timeline .tl-shot.on .tl-pick").getAttribute("title");

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

for (const name of ["Frames", "Animate", "Locations", "Characters"])
  test(`arrow keys step through the strip on ${name}`, async ({ page }) => {
    await step(page, name);
    await page.locator(".shot-timeline .tl-pick").first().click();
    const first = await current(page);
    const count = await page.locator(".shot-timeline .tl-pick").count();
    await page.locator("body").click({ position: { x: 1, y: 1 } }); // focus off the strip's button
    await page.keyboard.press("ArrowRight");
    if (count > 1) await expect.poll(() => current(page)).not.toBe(first);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => current(page)).toBe(first);
  });

test("arrow keys step through a shot's middle and last frames too, not just shots", async ({ page }) => {
  const p = await film();
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) =>
      s.id === 1
        ? {
            ...s,
            tier: "acting",
            mid: [{ file: "keyframes/m0.png", status: "approved" }],
            endFrame: "own",
            end: { file: "keyframes/e0.png", status: "approved" },
          }
        : s,
    ),
  });
  await page.reload();
  await step(page, "Frames");
  await page.locator(".shot-timeline .tl-pick").first().click();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-editor="mid0:1"]')).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-editor="end:1"]')).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('[data-editor="kf:2"]')).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-editor="end:1"]')).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-editor="mid0:1"]')).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-editor="kf:1"]')).toBeVisible();
});

test("arrow keys leave the strip alone while typing", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".shot-timeline .tl-pick").first().click();
  const first = await current(page);
  await page.locator("textarea").first().click();
  await page.keyboard.press("ArrowRight");
  expect(await current(page)).toBe(first);
});
