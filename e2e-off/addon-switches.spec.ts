// With DARKROOM_PUBLISHING and DARKROOM_DATA_COLLECTION both off (playwright.off.config.ts): the Post step, the
// Schedule/Analytics/Making tabs and their routes don't exist; the last step is Export, and its Download button
// downloads the rendered cut.
import { expect, test } from "@playwright/test";
import seed from "../e2e/seed.js";

test.beforeEach(async () => await seed());

test("Home has no Schedule, Analytics or Making tab", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".films-head h1")).toBeVisible();
  for (const name of ["Schedule", "Analytics", "Making"])
    await expect(page.locator("#tabs button", { hasText: name })).toHaveCount(0);
  await expect(page.locator("#tabs button", { hasText: "Films" })).toBeVisible();
  await expect(page.locator("#tabs button", { hasText: "Settings" })).toBeVisible();
});

test("the publishing and data-collection routes are gone", async ({ page }) => {
  for (const path of [
    "/api/schedule",
    "/api/analytics",
    "/api/ready-to-post",
    "/api/making",
    "/api/posting/accounts",
  ]) {
    const res = await page.request.get(path, { failOnStatusCode: false });
    expect(res.status(), path).toBe(404);
  }
});

test("/api/health reports both switches off and drops the publishing fields", async ({ page }) => {
  const res = await page.request.get("/api/health");
  const h = await res.json();
  expect(h.publishing).toBe(false);
  expect(h.dataCollection).toBe(false);
  expect(h.posting).toBeUndefined();
  expect(h.postingSetup).toBeUndefined();
});

test("the last step is Export, not Post, and the Download button downloads the cut", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
  const stepNames = await page.locator("#steps button").allTextContents();
  expect(stepNames.some(s => s.includes("Post"))).toBe(false);
  expect(stepNames.some(s => s.includes("Export"))).toBe(true);

  await page.locator("#steps button", { hasText: "Export" }).click();
  await expect(page.locator("#view h1")).toHaveText("Export");
  await page.locator(".btn.primary", { hasText: "Render the cut" }).click();
  await expect(page.locator("a.btn.primary", { hasText: "Download the video" })).toBeVisible({ timeout: 30000 });

  const downloadPromise = page.waitForEvent("download");
  await page.locator("a.btn.primary", { hasText: "Download the video" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename().length).toBeGreaterThan(0);
});

test("a deep link to the Making tab falls back to Films, not a crash", async ({ page }) => {
  await page.goto("/#/making");
  await expect(page.locator(".films-head h1")).toBeVisible();
});
