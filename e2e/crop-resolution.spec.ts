// Crop always made a box shaped to the film's exact ratio, but saved it at whatever native pixel size the
// dragged box happened to cover - a tight zoom came out too small to use anywhere else (Animate's own minimum frame
// size, server/services/video.ts MIN_CLIP_FRAME_PX, included). The output now always comes out at the film's real
// frame resolution, scaled up or down to fit, never just whatever the crop region's own native size was.
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/frames?shot=1");
});

test("a crop saves at the film's real frame resolution, not the dragged box's native size", async ({ page }) => {
  const editor = page.locator('[data-editor="kf:1"]');
  await editor.getByRole("button", { name: "More for this frame" }).click();
  await page.getByRole("menuitem", { name: "Crop" }).click();
  await expect(page.locator(".crop-dlg")).toBeVisible();
  // The default box (centered, untouched) already covers less than the full picture on one axis for most source
  // shapes, so saving it with no drag already exercises a crop smaller than the film's frame.
  await page.locator(".crop-btns .btn", { hasText: "Save crop" }).click();
  await expect(page.locator(".crop-dlg")).toHaveCount(0);
  await expect
    .poll(async () =>
      page.evaluate(async () => (await (await fetch("/api/projects/test-film")).json()).project.shots[0].frame.dims),
    )
    .toEqual({ w: 1920, h: 1080 }); // test-film's format is 16:9 (seed.ts)
});
