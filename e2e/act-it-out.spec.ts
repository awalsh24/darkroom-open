// "Act it out" (Animate) must stay usable even after a camera error, and never carry one shot's broken recorder
// state onto another shot (UI fixes from first real use, item 1: approving or not approving anything else
// on the shot must never make the button disappear; the actual bug was a dead-end error with no way back, and
// no per-shot key, so it silently broke every other shot in the same session too).
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  // Simulate a denied/missing camera, same as getUserMedia rejecting in a real browser.
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (navigator.mediaDevices as any).getUserMedia = () => Promise.reject(new Error("denied"));
  });
  await page.goto("/#/test-film/animate");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("a camera error has a way back, and never hides Act it out on other shots", async ({ page }) => {
  await page.locator(".tl-pick").nth(2).click(); // shot 3: no reference yet
  await page.getByRole("button", { name: "Act it out…" }).click();
  await page.getByRole("button", { name: "Record" }).click();
  await expect(page.locator(".note.bad")).toBeVisible();

  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: "Act it out…" })).toBeVisible();

  await page.locator(".tl-pick").nth(3).click(); // a different shot
  await expect(page.getByRole("button", { name: "Act it out…" })).toBeVisible();
  await expect(page.locator(".note.bad")).toHaveCount(0);
});
