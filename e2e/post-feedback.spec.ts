// Dismiss and Try Again used to give no feedback at all while their request was in flight (forget() passed act() a
// null key, opting out of busy tracking entirely), unlike every other action button - a slow network meant a second
// click, same as the Approve/Post stall this shares a root cause with (act() in store.ts).
import { expect, test } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const SLOW_MS = 1200;

test.beforeEach(async ({ page }) => {
  await seed();
  const p = await film();
  await writeFilm({
    ...p,
    final: { file: "clips/a.mp4", name: "final.mp4" },
    posts: [
      {
        id: "p1",
        at: new Date().toISOString(),
        file: "clips/a.mp4",
        status: "failed",
        platforms: ["tiktok"],
        captions: {},
        results: { tiktok: { state: "failed" } },
        error: "Something broke.",
      },
    ],
  });
  await page.route("**/publish/p1/forget", async route => {
    await new Promise(r => setTimeout(r, SLOW_MS));
    await route.continue();
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/post");
});

test("Dismiss disables itself and says so at once, instead of giving no feedback", async ({ page }) => {
  const dismiss = page.getByRole("button", { name: "Dismiss and try again" });
  await expect(dismiss).toBeVisible();
  const start = Date.now();
  await dismiss.click();
  await expect(page.getByRole("button", { name: "Dismissing…" })).toBeDisabled({ timeout: 300 });
  expect(Date.now() - start).toBeLessThan(SLOW_MS);
});
