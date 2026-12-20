// A still shot has no clip to make, but its circle in the strip still needs approving before the film is done,
// the same as a real clip's: yellow until then, green once approved, and the Continue button follows.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const dot = (page: Page, shot: number) => page.locator(".shot-timeline .tl-shot").nth(shot).locator(".sdot").nth(1);

test.beforeEach(async () => {
  await seed();
  await writeFilm({
    ...(await film()),
    shots: (await film()).shots.map((s: { id: number }) => (s.id === 4 ? { ...s, tier: "still" } : s)),
  });
});

test("a still shot's circle needs approving too, and turns green once it is", async ({ page }) => {
  await page.goto("/#/test-film/animate?shot=4");
  await expect(dot(page, 3)).toHaveClass(/s-review/);
  await expect(page.locator(".insp-top .chip")).toHaveText("Still: approve it");

  await page.getByRole("button", { name: "✓ Approve this still" }).click();
  await expect.poll(async () => (await film()).shots[3].clip.status).toBe("approved");
  await expect(dot(page, 3)).toHaveClass(/s-approved/);
  await expect(page.locator(".insp-top .chip")).toHaveText("✓ Approved");
  const toggle = page.locator(".studio-verdict .btn.is-approved", { hasText: "✓ Approved" });
  await expect(toggle).toBeVisible();

  await toggle.click();
  await expect.poll(async () => (await film()).shots[3].clip.status).not.toBe("approved");
  await expect(dot(page, 3)).toHaveClass(/s-review/);
});

test("Animate isn't done until the still is approved too", async ({ page }) => {
  await writeFilm({
    ...(await film()),
    shots: (await film()).shots.map((s: { id: number; clip: object }) =>
      s.id === 4 ? s : { ...s, clip: { ...s.clip, status: "approved" } },
    ),
  });
  await page.goto("/#/test-film/animate?shot=1");
  await expect(page.getByRole("button", { name: "Edit anyway" })).toBeVisible();

  await page.locator(".tl-pick").nth(3).click();
  await page.getByRole("button", { name: "✓ Approve this still" }).click();
  await expect.poll(async () => (await film()).shots[3].clip.status).toBe("approved");
  await expect(page.getByRole("button", { name: "Continue to Edit" })).toBeVisible();
});
