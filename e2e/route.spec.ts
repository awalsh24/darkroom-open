// The address bar holds the step and the selected shot: a link or a reload lands in the same place, browser Back walks
// back through the steps, and Frames and Animate share the selected shot. (UI restructure, Phase 1.)
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test.beforeEach(async () => await seed());

test("a link opens that step and shot, and Back returns to it", async ({ page }) => {
  await page.goto("/#/test-film/animate?shot=3");
  await expect(page.locator(".insp-top h2")).toHaveText("Shot 3");

  await page.locator("#steps button", { hasText: "Edit" }).click();
  await expect(page).toHaveURL(/#\/test-film\/edit$/);

  await page.goBack();
  await expect(page).toHaveURL(/#\/test-film\/animate\?shot=3$/);
  await expect(page.locator(".insp-top h2")).toHaveText("Shot 3");
});

test("picking a shot updates the address without adding a Back step", async ({ page }) => {
  await page.goto("/#/test-film/story");
  await page.locator("#steps button", { hasText: "Animate" }).click();
  await page.locator(".tl-pick").nth(1).click();
  await expect(page).toHaveURL(/animate\?shot=2$/);
  await page.locator(".tl-pick").nth(3).click();
  await expect(page).toHaveURL(/animate\?shot=4$/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/test-film\/story$/);
});

test("going from Animate to change a frame remembers the way back", async ({ page }) => {
  await page.goto("/#/test-film/animate?shot=2");
  await page.locator(".frames-row .mini-pic").first().click();
  await expect(page.locator(".back-banner")).toContainText("Back to Animate · Shot 2");
  await expect(page).toHaveURL(/#\/test-film\/frames\?shot=2&back=animate:2$/);
});

// Darkroom opens on Films, so a link to a film that's gone lands there too.
test("an address for a film that doesn't exist opens Films", async ({ page }) => {
  await page.goto("/#/no-such-film/animate");
  await expect(page.locator(".films-head h1")).toBeVisible();
  await expect(page).toHaveURL(/#\/films$/);
});

test("the side panel closes when you move to another step", async ({ page }) => {
  await page.goto("/#/test-film/frames?shot=1");
  await page.locator(".ref-rail").click();
  await page.locator(".ref-pane .strip-edit").first().click({ force: true });
  await expect(page.locator(".side-panel")).toBeVisible();
  await page.locator("#steps button", { hasText: "Animate" }).click();
  await expect(page.locator(".side-panel")).toHaveCount(0);
  await page.goBack();
  await expect(page.locator(".side-panel")).toHaveCount(0);
});
