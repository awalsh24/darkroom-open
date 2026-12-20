// The core flow, end to end, in test mode: open a film, visit every page, make or paste a picture on each step that
// has one, make a clip, export from Edit. The UI restructure must keep this passing before and after every phase.
import { expect, test, type Page } from "@playwright/test";
import seed, { film } from "./seed.js";
import { E2E_ROOT } from "./env.js";

const PAGES = ["Story", "Characters", "Locations", "Frames", "Animate", "Edit", "Post"];
const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();
const PNG = `${E2E_ROOT}/test-film/assets/settings/room.png`;

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("the core flow: every page, a picture on each step, a clip, an export", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));

  for (const name of PAGES) {
    await step(page, name);
    await expect(page.locator("#view h1")).toBeVisible();
  }

  // Characters: the main character's sheet is pasted in (sheets are drawn in the Gemini app).
  await step(page, "Characters");
  await page.locator('[id^="stage-up-sheet-"]').first().setInputFiles(PNG);
  await expect.poll(async () => (await film()).character?.sheet).toBeTruthy();

  // Locations: a location picture generated again.
  await step(page, "Locations");
  const locBefore = (await film()).locations[0].still.gen;
  await page.locator('[data-editor="loc:room"] .studio-go').first().click();
  await expect.poll(async () => (await film()).locations[0].still.gen, { timeout: 15000 }).toBeGreaterThan(locBefore);

  // Frames: a frame generated again, another pasted and approved.
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(2).click();
  const kfBefore = (await film()).shots[2].frame.gen;
  await page.locator('[data-editor="kf:3"] .studio-go').click();
  await expect.poll(async () => (await film()).shots[2].frame.gen, { timeout: 15000 }).toBeGreaterThan(kfBefore);

  await page.locator(".tl-pick").nth(3).click();
  const pastedBefore = (await film()).shots[3].frame.file;
  await page.locator("#stage-up-kf-4").setInputFiles(PNG);
  await expect.poll(async () => (await film()).shots[3].frame.file).not.toBe(pastedBefore);
  await page.locator('[data-editor="kf:4"]').getByRole("button", { name: "✓ Approve" }).click(); // a frame is approved before it can be animated
  await expect.poll(async () => (await film()).shots[3].frame.status).toBe("approved");

  // Animate: a clip is made for a shot that has none.
  await step(page, "Animate");
  await page.locator(".tl-pick").nth(3).click();
  await page.locator(".maker-clip .btn.primary").click();
  await expect.poll(async () => (await film()).shots[3].clip.file, { timeout: 15000 }).toBeTruthy();

  // Edit: the timeline is exported into the film's final video, ready on Post.
  await step(page, "Edit");
  await expect(page.locator(".ed-item").first()).toBeVisible();
  await page.locator(".ed-bar .btn.primary").click();
  await expect.poll(async () => (await film()).final?.file, { timeout: 60000 }).toBeTruthy();

  expect(errors).toEqual([]);
});
