// The chain-link between two adjacent shots in the strip: the later shot's already-built picture becomes
// the earlier shot's last frame - reassigned, not copied, so the later shot goes back to empty.
import { expect, test } from "@playwright/test";
import seed, { film } from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/frames?shot=1");
});

test("clicking it moves shot 2's picture to be shot 1's last frame, leaving shot 2 empty", async ({ page }) => {
  const button = page.getByRole("button", { name: "Use shot 2's picture as shot 1's last frame" });
  await expect(button).toBeVisible();
  await button.click();
  await expect.poll(async () => (await film()).shots[0].end?.file).toBe("keyframes/2.png");
  await expect.poll(async () => (await film()).shots[0].endFrame).toBe("own");
  await expect.poll(async () => (await film()).shots[1].frame?.file ?? null).toBeNull();
});
