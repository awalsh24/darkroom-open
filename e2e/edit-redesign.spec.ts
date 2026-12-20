// The Edit redesign: the four renamed tabs, both side panels resizing from their whole edge even
// scrolled (the bug the redesign fixes), the right panel following the selection, a newer approved take offering
// Swap in with the trim clamped, Tie/Untie, and ▶ Play.
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ROOT } from "./env.js";
import seed, { film, writeFilm } from "./seed.js";
import { readEditDoc } from "./store.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const saved = async (): Promise<any> => await readEditDoc("test-film");
const main = (page: Page) => page.locator(".ed-row.is-main .ed-item");

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await page.locator("#steps button", { hasText: "Edit" }).click();
  await expect(main(page).first()).toBeVisible();
});

test("the four tabs switch, each to its own panel", async ({ page }) => {
  await expect(page.locator(".ed-tabs button")).toHaveText(["Media", "Sounds", "Voices", "Text"]);
  await page.locator(".ed-tabs button", { hasText: "Sounds" }).click();
  await expect(page.locator(".ed-snd-add")).toBeVisible();
  await page.locator(".ed-tabs button", { hasText: "Voices" }).click();
  await expect(page.locator(".ed-group h4", { hasText: "Cast" })).toBeVisible();
  await page.locator(".ed-tabs button", { hasText: "Text" }).click();
  await expect(page.locator(".ed-textcard").first()).toBeVisible();
  await page.locator(".ed-tabs button", { hasText: "Media" }).click();
  await expect(page.locator(".ed-libgrid")).toBeVisible();
});

test("both panels resize from their whole edge, even scrolled", async ({ page }) => {
  await page.locator(".ed-tabs button", { hasText: "Voices" }).click();
  await page.locator(".ed-left-scroll").evaluate(el => el.scrollTo(0, el.scrollHeight));
  const left = (await page.locator(".ed-left").boundingBox())!;
  await page.mouse.move(left.x + left.width - 2, left.y + 150);
  await page.mouse.down();
  await page.mouse.move(left.x + left.width + 120, left.y + 150, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await page.locator(".ed-left").boundingBox())!.width).toBeGreaterThan(left.width + 80);

  const right = (await page.locator(".ed-right").boundingBox())!;
  await page.mouse.move(right.x + 2, right.y + 150);
  await page.mouse.down();
  await page.mouse.move(right.x - 100, right.y + 150, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => (await page.locator(".ed-right").boundingBox())!.width)
    .toBeGreaterThan(right.width + 60);
});

test("the right panel follows the selection", async ({ page }) => {
  await expect(page.locator(".ed-insp-empty")).toBeVisible();
  await main(page).first().click();
  await expect(page.locator(".ed-sec legend", { hasText: "Timing" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ed-insp-empty")).toBeVisible();
});

test("a clip with a newer approved take shows Swap in, which keeps the trim clamped to the new file's length", async ({
  page,
}) => {
  // The Edit document only exists once something is actually saved to it (its first GET builds the default cut
  // in memory, but doesn't write it) - force that save first, so the cut below stays on clips/a.mp4 rather than
  // being rebuilt fresh from the shots (which would already use the new file, and never show a mismatch).
  await page.locator(".ed-tools button", { hasText: "Snap" }).click();
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");

  // A new, shorter take approved for shot 1 after that cut already placed clips/a.mp4 (4s).
  const assets = path.join(E2E_ROOT, "test-film", "assets", "clips");
  fs.copyFileSync(path.join(assets, "a.mp4"), path.join(assets, "b.mp4"));
  const p = await film();
  p.shots[0].clip = {
    file: "clips/b.mp4",
    status: "approved",
    takes: [...p.shots[0].clip.takes, { file: "clips/b.mp4", label: "Newer", cost: 0.2, seconds: 2 }],
  };
  await writeFilm(p);
  await page.reload();
  await expect(main(page).first()).toBeVisible();

  await main(page).first().click();
  await expect(page.locator(".ed-sec legend", { hasText: "New take" })).toBeVisible();
  await page.locator(".ed-sec button", { hasText: "Swap in" }).click();
  await expect(page.locator(".ed-sec legend", { hasText: "New take" })).toHaveCount(0);
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");

  const t = await saved();
  const swapped = t.items.find((i: { shotId?: unknown }) => String(i.shotId) === "1");
  expect(swapped.file).toBe("clips/b.mp4");
  expect(swapped.srcDur).toBe(2);
  expect((swapped.out - swapped.in) / (swapped.speed || 1)).toBeLessThanOrEqual(2 + 1e-6);
});

// One second of silence as a WAV file (e2e/edit.spec.ts's own helper, duplicated rather than shared across files -
// this suite's own convention).
function wav() {
  const n = 8000,
    b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

test("Tie ties the selected sound to the selected clip, and Untie clears it", async ({ page }) => {
  await page.locator(".ed-tabs button", { hasText: "Sounds" }).click();
  await page
    .locator(".ed-panel input[type=file]")
    .setInputFiles({ name: "creak.wav", mimeType: "audio/wav", buffer: wav() });
  const card = (await page.locator(".ed-lib.k-audio").first().boundingBox())!,
    row = (await page.locator(".ed-row.audio").first().boundingBox())!;
  await page.mouse.move(card.x + 20, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(row.x + 40, row.y + row.height / 2, { steps: 10 });
  await page.mouse.up();
  const sound = page.locator(".ed-row.audio").first().locator(".ed-item");
  // Dropped from the library, it's already selected (commands.ts's addFromLibrary) - shift-click only the main
  // clip to add it to that selection, not the sound again (which would toggle it back off).
  await expect(sound).toHaveCount(1);

  await main(page)
    .first()
    .click({ modifiers: ["Shift"] });
  await page.locator(".ed-tools button", { hasText: "Tie" }).click();
  await expect(sound.locator(".ed-tie-badge")).toBeVisible();
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");
  let t = await saved();
  let tied = t.items.find((i: { type: string }) => i.type === "audio");
  expect(tied.tie?.to).toBeTruthy();

  await page.keyboard.press("Escape");
  await sound.click();
  await page.locator(".ed-sec button", { hasText: "Untie" }).click();
  await expect(sound.locator(".ed-tie-badge")).toHaveCount(0);
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");
  t = await saved();
  tied = t.items.find((i: { type: string }) => i.type === "audio");
  expect(tied.tie ?? null).toBeNull();
});

test("▶ Play opens, steps by shot, and closes with Escape", async ({ page }) => {
  await page.locator(".topbar button", { hasText: "Play" }).click();
  await expect(page.locator(".play-card")).toBeVisible();
  await expect(page.locator(".play-segs span")).toHaveCount(4);
  await page.locator(".play-toggle").click(); // pause before stepping, so the step is the only thing that moves it
  const before = await page.locator(".play-canvas").screenshot();
  await page.locator(".play-step[aria-label='Next shot']").click();
  await expect
    .poll(async () => Buffer.compare(before, await page.locator(".play-canvas").screenshot()) !== 0)
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".play-card")).toHaveCount(0);
});
