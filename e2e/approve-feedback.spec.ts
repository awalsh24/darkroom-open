// Approve (and unapprove, reject, unreject) flip the moment they're clicked, not after the round trip - every
// act() call flushes pending edits first (store.ts), which queues behind another action's own flush when one is
// already in flight (saveQueue.ts), so without an optimistic update the button used to visibly do nothing for
// however long that took ("Approve stalls while something else is generating").
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

const SLOW_MS = 1500;

test.beforeEach(async ({ page }) => {
  await seed();
  // A slow page-save stands in for "something else queued ahead of this action" - act()'s own await flush() has to
  // sit through it before the approve request even goes out.
  await page.route("**/api/projects/test-film", async route => {
    if (route.request().method() !== "PUT") return route.continue();
    await new Promise(r => setTimeout(r, SLOW_MS));
    await route.continue();
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/frames?shot=2"); // the seed's own "review" shot
});

test("Approve shows Approved at once, even while a slow save queues ahead of it", async ({ page }) => {
  const editor = page.locator('[data-editor="kf:2"]');
  const start = Date.now();
  await editor.getByRole("button", { name: "✓ Approve" }).click();
  await expect(editor.getByRole("button", { name: "✓ Approved" })).toBeVisible({ timeout: 300 });
  expect(Date.now() - start).toBeLessThan(SLOW_MS);
});
