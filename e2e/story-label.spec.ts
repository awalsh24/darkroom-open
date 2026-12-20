// A shot's story label (`beat`) is edited in the Walkthrough, which holds it until its Save like its other fields.
// (Story no longer shows the shot list, and the plants panel is gone; plans can still carry plants.)
import { expect, test } from "@playwright/test";
import seed, { film } from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("a story label on the Walkthrough waits for its Save", async ({ page }) => {
  await page.locator(".topbar button", { hasText: "Walkthrough" }).click();
  const over = page.locator(".walk-over");
  await over.getByLabel("Shot 3 story label").fill("Held label");
  await page.waitForTimeout(1500); // well past the autosave delay
  expect((await film()).shots[2].beat).toBeUndefined();
  await over.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await film()).shots[2].beat, { timeout: 5000 }).toBe("Held label");
});

test("Story shows how many shots there are and opens the Walkthrough", async ({ page }) => {
  const n = (await film()).shots.length;
  await expect(page.locator(".composer-shots")).toContainText(`${n} shots`);
  await page.locator(".composer-shots button").click();
  await expect(page.locator(".walk-over")).toBeVisible();
});
