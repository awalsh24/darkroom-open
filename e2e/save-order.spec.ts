// Saves go out one at a time: with the server slowed so several saves pile up behind one that's still out
// (typing in bursts, each pause long enough to start a save), there's never more than one in flight, every character
// is kept, and the film on the server ends with exactly what was typed. Before the queue, the saves waiting behind one
// went out together and could land in either order.
import { expect, test } from "@playwright/test";
import seed, { film } from "./seed.js";

const SLOW_MS = 1500; // longer than two bursts of typing, so two saves wait behind it
const PAUSE_MS = 650; // just past the page's 600 ms save delay

test("steady typing against a slow server keeps every character, one save in flight at a time", async ({ page }) => {
  await seed();
  let inFlight = 0,
    most = 0,
    saves = 0;
  await page.route("**/api/projects/test-film", async route => {
    if (route.request().method() !== "PUT") return route.continue();
    inFlight++;
    saves++;
    most = Math.max(most, inFlight);
    await new Promise(r => setTimeout(r, SLOW_MS));
    await route.continue();
    inFlight--;
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/frames?shot=2");
  const box = page.locator('[data-editor="kf:2"]').getByLabel("Image prompt");
  await box.fill("");
  const text = "the quick brown fox jumps over the lazy dog, then naps in the sun by the open door";
  for (const word of text.split(/(?<= )/)) {
    await box.pressSequentially(word, { delay: 20 });
    await page.waitForTimeout(PAUSE_MS);
  }
  await expect.poll(async () => (await film()).shots[1].prompt, { timeout: 20_000 }).toBe(text);
  expect(most).toBe(1);
  expect(saves).toBeGreaterThan(2);
  await page.reload();
  await expect(page.locator('[data-editor="kf:2"]').getByLabel("Image prompt")).toHaveValue(text);
});
