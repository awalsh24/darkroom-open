// A shot's seconds, in the shot's heading, and its tier, at the foot of the prompt box like a chat app's model
// picker - both on Frames, saved as they're made. (The shots no longer need approving.
// What happens and the voiceover moved to the Walkthrough only, which has its own coverage in
// walkthrough-over.spec.ts.)
import { expect, test } from "@playwright/test";
import seed, { film } from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
});

test("tier and seconds are changed on Frames", async ({ page }) => {
  await page.goto("/#/test-film/frames?shot=3");
  const editor = page.locator('[data-editor="kf:3"]'),
    head = editor.locator(".studio-head"),
    tier = editor.locator(".studio-actions").getByLabel("Shot 3 tier");
  await expect(tier).toHaveValue("hero");
  await expect(head.getByLabel("Shot 3 seconds")).toHaveValue("3");
  await tier.selectOption("acting");
  await expect.poll(async () => (await film()).shots[2].tier, { timeout: 5000 }).toBe("acting");
  const secs = head.getByLabel("Shot 3 seconds");
  await secs.fill("6");
  await secs.press("Enter");
  await expect.poll(async () => (await film()).shots[2].dur, { timeout: 5000 }).toBe(6);
  // Out of range is held to the model's limits.
  await secs.fill("40");
  await secs.press("Enter");
  await expect.poll(async () => (await film()).shots[2].dur, { timeout: 5000 }).toBe(15);
  // A Still shot has no last frame to make, the same as when Animate sets it.
  const addLast = page.getByRole("button", { name: "Add a last frame" });
  await expect(addLast).toBeVisible();
  await tier.selectOption("still");
  await expect(addLast).toHaveCount(0);
  await expect.poll(async () => (await film()).shots[2].tier, { timeout: 5000 }).toBe("still");
});
