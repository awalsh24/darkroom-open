// UI fixes, item 10: the ⋯ menu existed only on Frames. Animate's clip stage has no picture to move or set as a
// style reference (that's Frames' own job on the exact same picture, and Animate's clip actions already live in
// the ActionBar beside it) - but the start-frame preview it shows before a clip exists is the same picture Frames
// edits, so it gets the same menu here too. A clip itself does get its own Crop once one exists: ffmpeg crops and
// scales the whole clip, server-side (web/js/components/crop.ts pickClipBox, server/services/video.ts cropClip) -
// a canvas, Frames' way of doing it, can't touch video at all.
import { expect, test } from "@playwright/test";
import seed, { film } from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/animate");
});

test("the start-frame stage on Animate has the same ⋯ menu as Frames, minus Remove", async ({ page }) => {
  await page.locator(".tl-pick").nth(2).click(); // shot 3: no clip yet, shows its start frame
  const stage = page.locator(".studio-pic .stage");
  await stage.locator(".more-menu button").click();
  const items = page.locator(".more-list button");
  await expect(items).toHaveText(["Crop", "Move something in this picture", "Use as style reference"]);

  await items.getByText("Use as style reference").click();
  await expect.poll(async () => (await film()).styleRef).toBe("keyframes/3.png");
});

test("a clip's own stage gets a Crop, saved as a new take with the old clip kept as an earlier one", async ({
  page,
}) => {
  await page.locator(".tl-pick").nth(0).click(); // shot 1: already has a clip (seed.ts)
  const stage = page.locator(".studio-pic .stage");
  await expect(stage.locator("video")).toBeVisible();
  await stage.getByRole("button", { name: "More for this clip" }).click();
  await expect(page.locator(".more-list button")).toHaveText(["Crop"]);
  await page.getByRole("menuitem", { name: "Crop" }).click();
  await expect(page.locator(".crop-dlg")).toBeVisible();
  await expect(page.locator(".crop-stage video")).toBeVisible(); // the clip itself, not a canvas snapshot
  await page.locator(".crop-btns .btn", { hasText: "Save crop" }).click();
  await expect(page.locator(".crop-dlg")).toHaveCount(0);
  await expect
    .poll(async () => (await film()).shots[0].clip.takes.map((t: { label?: string }) => t.label))
    .toEqual(["Test", "Cropped"]);
});
