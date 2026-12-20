// UI fixes, item 4: the start/middle/last frame thumbnails used to sit in their own full-width row above the clip
// and the prompt box, pushing both out of view on a real shot with a few middle frames. They now sit beside the
// prompt box (inside .studio-side), so the clip stage and the prompt box are the first things in each column.
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/animate?shot=3");
});

test("the frames row sits beside the prompt box, not above the clip stage", async ({ page }) => {
  await expect(page.locator(".studio-side .frames-row")).toBeVisible();
  await expect(page.locator(".studio > .frames-row")).toHaveCount(0);

  const stageTop = (await page.locator(".studio-pic .stage").boundingBox())?.y ?? Infinity;
  const header = await page.locator(".insp-top").boundingBox();
  const headerBottom = header ? header.y + header.height : 0;
  // The clip stage follows directly after the shot header - nothing full-width sits between them anymore.
  expect(stageTop).toBeLessThan(headerBottom + 40);
});
