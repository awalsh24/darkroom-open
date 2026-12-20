// UI fixes, item 9: a shot's last frame must use exactly the same layout and controls as its start frame - only the
// title ("Last frame · Shot N") and the chain differ. Before this, the last-frame editor was missing the
// seconds/tier fields, the style-reference toggle, and only offered "Stop using a last frame" in its menu.
// (The picture's ⋯ and the whole item's ⋯ merged into the one hover menu, so everything below is there now.)
import { expect, test } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

test.beforeEach(async ({ page }) => {
  const p = await seed().then(() => film());
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) =>
      s.id === 1
        ? {
            ...s,
            endFrame: "own",
            end: { file: "keyframes/2.png", status: "approved", versions: [{ file: "keyframes/2.png" }], gen: 1 },
          }
        : s,
    ),
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/frames?shot=1");
  await page.locator(".shot-timeline .tl-chain-pick").last().click();
});

test("the last-frame editor has the same seconds, tier and style-reference controls as a start frame", async ({
  page,
}) => {
  const editor = page.locator('[data-editor="end:1"]');
  await expect(editor.locator(".ctitle")).toHaveText("Last frame · Shot 1");
  await expect(editor.getByLabel("Shot 1 seconds")).toBeVisible();
  await expect(editor.getByLabel("Shot 1 tier")).toBeVisible();

  await editor.locator(".stage .more-menu button").click();
  await expect(page.getByRole("menuitem", { name: "Use as style reference" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Stop using a last frame" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete shot" })).toBeVisible();
});
