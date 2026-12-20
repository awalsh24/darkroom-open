// Animate's camera line and motion prompt are one box now (UI fixes, item 3): the camera line sits inside
// .prompt-box above the motion textarea, and the note beneath it says exactly where the camera field goes for
// this shot's model — folded into the prompt (most models) or sent as real values (the H3 Max "camera" tier).
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/animate");
  await page.locator(".tl-pick").nth(2).click();
});

test("camera and motion are one box, worded for the shot's current model", async ({ page }) => {
  const box = page.locator(".prompt-box");
  await expect(box.locator(".cam-line")).toBeVisible();
  await expect(box.locator("textarea.prompt-edit")).toBeVisible();
  // The per-model note (health's clipModels[model].hint, config.ts) replaced the old fixed two-phrase copy this
  // test used to check for literally - it now writes full prompt-style guidance per model, but the same
  // folded-into-the-prompt vs sent-as-real-values distinction is still in there, just worded as part of it.
  await expect(page.locator(".note", { hasText: "camera first" })).toBeVisible();

  await page.locator('select[aria-label="Quality"]').selectOption("camera");
  await expect(box.locator(".cam-line")).toBeVisible();
  await expect(page.locator(".note", { hasText: "sent as real values, not words" })).toBeVisible();
});
