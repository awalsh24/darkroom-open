// Every bottom strip has one tile size, whatever the film's shape (Fetch's 9:16 tiles were a third the
// size of a 16:9 film's). A vertical picture fills its tile and shows its middle; the strip itself stays the same height.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const TILE = { width: 110, height: 62 };
const size = async (page: Page, selector: string) => {
  const box = await page.locator(selector).first().boundingBox();
  return { width: Math.round(box?.width || 0), height: Math.round(box?.height || 0) };
};

for (const format of ["16:9", "9:16"]) {
  test(`a ${format} film's shot strip tiles are ${TILE.width}×${TILE.height}, the picture filling the tile`, async ({
    page,
  }) => {
    await seed();
    await writeFilm({ ...(await film()), format });
    await page.goto("/#/test-film/frames?shot=1");
    const tile = ".shot-timeline .tl-pick .thumb";
    await expect(page.locator(`${tile} img`).first()).toBeVisible();
    expect(await size(page, tile)).toEqual(TILE);
    expect(await size(page, `${tile} img`)).toEqual(TILE);
    expect(
      await page
        .locator(`${tile} img`)
        .first()
        .evaluate(i => getComputedStyle(i).objectFit),
    ).toBe("cover");
    await page.locator(".shot-timeline").screenshot({ path: `test-results/strip-${format.replace(":", "x")}.png` });
  });

  test(`a ${format} film's Locations strip uses the same tile`, async ({ page }) => {
    await seed();
    await writeFilm({ ...(await film()), format });
    await page.goto("/#/test-film/locations");
    await expect(page.locator(".asset-strip .tl-pick .thumb img").first()).toBeVisible();
    expect(await size(page, ".asset-strip .tl-pick .thumb")).toEqual(TILE);
  });
}

test("the picture on the page keeps the film's own shape: only the strip crops", async ({ page }) => {
  await seed();
  await writeFilm({ ...(await film()), format: "9:16" });
  await page.goto("/#/test-film/frames?shot=1");
  const { width, height } = await size(page, ".shot-timeline .tl-pick .thumb");
  expect(width).toBeGreaterThan(height);
  const ar = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ar").trim());
  expect(ar.replace(/\s/g, "")).toBe("9/16");
});

// UI fixes, item 8: picking a middle or last frame in the strip used to still highlight the start tile (the
// highlight was keyed off the whole .tl-shot being selected, not which of its tiles was actually open).
test("picking a last frame in the strip highlights only that tile, not the start frame", async ({ page }) => {
  const p = await film();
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
  await page.goto("/#/test-film/frames?shot=1");
  const shot1 = page.locator(".shot-timeline .tl-shot").first();
  await expect(shot1.locator(".tl-pick.on")).toHaveCount(1);

  await shot1.locator(".tl-chain-pick").last().click();
  await expect(shot1.locator(".tl-pick.on")).toHaveCount(0);
  await expect(shot1.locator(".tl-chain-pick.on")).toHaveCount(1);

  await shot1.locator(".tl-pick").click();
  await expect(shot1.locator(".tl-pick.on")).toHaveCount(1);
  await expect(shot1.locator(".tl-chain-pick.on")).toHaveCount(0);
});
