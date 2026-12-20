// Drag to reorder shots on the bottom strip (components/reorder.ts). The drop event's own target isn't trusted on
// its own: right at a tile's trailing edge the pointer can land on whatever sits just after it (the "+" to insert a
// shot, a gap) rather than the tile itself, so the move used to silently do nothing even though the drop-after
// highlight (set by the dragover that just fired) was still showing exactly where it was going.
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/frames");
  await page.locator(".shot-timeline .tl-pick").first().click();
});

const keys = (page: import("@playwright/test").Page) =>
  page.locator(".shot-timeline .tl-shot").evaluateAll(els => els.map(e => (e as HTMLElement).dataset.key));

test("a drop that lands just past the tile's edge still moves it, using the highlighted card", async ({ page }) => {
  await page.evaluate(() => {
    const tiles = Array.from(document.querySelectorAll(".shot-timeline .tl-shot")) as HTMLElement[];
    const src = tiles[0],
      dst = tiles[2],
      dt = new DataTransfer();
    const r1 = src.getBoundingClientRect();
    src.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, dataTransfer: dt, clientX: r1.left + 5, clientY: r1.top + 5 }),
    );
    const r2 = dst.getBoundingClientRect(),
      x = r2.left + r2.width * 0.9,
      y = r2.top + r2.height / 2;
    // The highlight comes from a real dragover on the tile itself...
    dst.dispatchEvent(
      new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
    );
    // ...but the drop fires on a sibling just past it (the Insert "+"), the way an overshot real drag would land.
    const sibling = dst.nextElementSibling as HTMLElement;
    sibling.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
    );
  });
  await expect.poll(() => keys(page)).toEqual(["kf:2", "kf:3", "kf:1", "kf:4"]);
});
