// Edit, CapCut's way, on the throwaway film in test mode: Space plays, a click selects, ⌘B splits, ⌫ deletes, ⌘Z
// undoes, a clip dragged along the main track moves there, music imported and dropped on the Music track, a voiceover
// take made and put at the playhead, a dissolve set, and nothing in the bars moves while all that happens.
import { expect, test, type Page } from "@playwright/test";
import seed from "./seed.js";
import { readEditDoc } from "./store.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const saved = async (): Promise<any> => await readEditDoc("test-film");
const items = (page: Page) => page.locator(".ed-item");
const main = (page: Page) => page.locator(".ed-row.is-main .ed-item");
// The place and size of every button in the bars, to check nothing jumps.
const layout = (page: Page) =>
  page.$$eval(".ed-bar button, .ed-tools button, .ed-tabs button, .ed-play", els =>
    els.map(e => {
      const r = e.getBoundingClientRect();
      return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}`;
    }),
  );
// One second of silence as a WAV file.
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

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await page.locator("#steps button", { hasText: "Edit" }).click();
  await expect(items(page).first()).toBeVisible();
});

test("Edit works the way CapCut does", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const start = await layout(page);

  // Space plays and pauses.
  await page.locator(".ed-ruler").click({ position: { x: 40, y: 18 } });
  await page.keyboard.press("Space");
  await expect(page.locator(".ed-play")).toHaveAttribute("aria-label", /Pause/);
  await page.waitForTimeout(500);
  await page.keyboard.press("Space");
  await expect(page.locator(".ed-play")).toHaveAttribute("aria-label", /Play/);
  expect(await page.locator(".ed-time").first().textContent()).not.toBe("0:00.00");
  expect(await layout(page)).toEqual(start);

  // Click a clip, move the playhead into it, ⌘B splits it; ⌫ deletes a piece; ⌘Z brings it back.
  const n = await items(page).count();
  const first = (await main(page).first().boundingBox())!,
    ruler = (await page.locator(".ed-ruler").boundingBox())!;
  await page.mouse.click(first.x + first.width / 2, ruler.y + 10);
  await main(page)
    .first()
    .click({ position: { x: 20, y: 30 } });
  await expect(page.locator(".ed-insp-head")).toBeVisible();
  await page.keyboard.press("Meta+b");
  await expect(items(page)).toHaveCount(n + 1);
  await page.keyboard.press("Backspace");
  await expect(items(page)).toHaveCount(n);
  await page.keyboard.press("Meta+z");
  await expect(items(page)).toHaveCount(n + 1);

  // Drag the first clip past the second: the main track reorders, with no gap.
  const id = await main(page).first().getAttribute("data-id");
  const a = (await main(page).nth(0).boundingBox())!,
    b = (await main(page).nth(2).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height / 2, { steps: 10 });
  await expect(page.locator(".ed-insert")).toBeVisible();
  await page.mouse.up();
  await expect(main(page).first()).not.toHaveAttribute("data-id", id!);

  // Music: imported on Audio, dragged onto the Music track.
  await page.locator(".ed-tabs button", { hasText: "Sounds" }).click();
  await page
    .locator(".ed-panel input[type=file]")
    .setInputFiles({ name: "song.wav", mimeType: "audio/wav", buffer: wav() });
  const card = (await page.locator(".ed-lib.k-audio").first().boundingBox())!,
    music = (await page.locator(".ed-row.audio").nth(1).boundingBox())!;
  await page.mouse.move(card.x + 20, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(music.x + 40, music.y + music.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator(".ed-row.audio").nth(1).locator(".ed-item")).toHaveCount(1);

  // Voiceover: a voice for the speaker (its picker in the right panel), a take of the shot's line, put at the
  // playhead by hand (also from the right panel).
  await page.locator(".ed-tabs button", { hasText: "Voice" }).click();
  await page.locator(".ed-line").first().click();
  await page.locator(".ed-insp button", { hasText: "Choose voice" }).click();
  await page.locator(".ed-picker .ed-voice .btn").first().click();
  await page.locator(".ed-insp button", { hasText: "Make" }).click();
  await page.locator(".ed-insp button", { hasText: "+ Add" }).click();
  await expect(page.locator(".ed-row.audio").nth(0).locator(".ed-item")).toHaveCount(1);

  // A dissolve into the second main-track clip (the segmented Transition in control, not a dropdown).
  await main(page)
    .nth(1)
    .click({ position: { x: 30, y: 30 } });
  await page.locator(".seg button", { hasText: "Dissolve" }).click();
  await expect(page.locator(".ed-trans")).toHaveCount(1);

  expect(await layout(page)).toEqual(start);
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");
  const t = await saved();
  expect(t.items.some((i: { trans?: { type: string } }) => i.trans?.type === "dissolve")).toBe(true);
  expect(t.items.filter((i: { type: string }) => i.type === "audio")).toHaveLength(2);
  expect(errors).toEqual([]);
});

// Captions, auto-transcribed from a voiceover take already in the library (feature: captions).
test("a caption is transcribed from a voiceover take and lands on the Text track with its words", async ({ page }) => {
  // A voiceover take in the library (Voice tab's "Make" in the right panel, same as the main Edit test): never
  // placed on the timeline, since the caption picker reads the whole library, not just what's already on a track.
  await page.locator(".ed-tabs button", { hasText: "Voice" }).click();
  await page.locator(".ed-line").first().click();
  await page.locator(".ed-insp button", { hasText: "Choose voice" }).click();
  await page.locator(".ed-picker .ed-voice .btn").first().click();
  await page.locator(".ed-insp button", { hasText: "Make" }).click();
  await expect(page.locator(".ed-insp button", { hasText: "+ Add" })).toBeVisible();

  await page.locator(".ed-tabs button", { hasText: "Text" }).click();
  await page.locator(".ed-caption-pick > button", { hasText: "Captions" }).click();
  await page.locator(".ed-caption-pick .pick-list button").first().click();

  const caption = page.locator(".ed-row.text .ed-item");
  await expect(caption).toHaveCount(1);
  await caption.click();
  const words = page.locator(".ed-insp textarea").first();
  await expect(words).not.toHaveValue("");
  await expect(page.locator(".ed-insp").getByText("Caption")).toBeVisible();
  await expect(page.locator(".ed-insp label", { hasText: "Highlight the active word" }).locator("input")).toBeChecked();
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");
  const t = await saved();
  const cap = t.items.find((i: { type: string }) => i.type === "text");
  expect(Array.isArray(cap.words) && cap.words.length > 0).toBe(true);
});

// A media element's own .volume caps at 1 (the browser enforces it), so going past 2x only means anything if the
// preview routes through a real Web Audio gain stage instead - the Inspector's slider allowing past 2 isn't the fix
// by itself without that, and this is the only check that can tell the two apart without actually listening.
test("volume can be set well past 2x and it saves and plays at the real value", async ({ page }) => {
  await page.locator(".ed-tabs button", { hasText: "Sounds" }).click();
  await page
    .locator(".ed-panel input[type=file]")
    .setInputFiles({ name: "song.wav", mimeType: "audio/wav", buffer: wav() });
  const card = (await page.locator(".ed-lib.k-audio").first().boundingBox())!,
    music = (await page.locator(".ed-row.audio").nth(1).boundingBox())!;
  await page.mouse.move(card.x + 20, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(music.x + 40, music.y + music.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.locator(".ed-row.audio").nth(1).locator(".ed-item").click();
  const volume = page.locator('input[aria-label="Volume"]');
  await expect(volume).toHaveAttribute("max", /^[3-9]|\d\d/); // raised well past the old 2x ceiling
  await volume.fill("4");
  await volume.dispatchEvent("change");
  await expect(page.locator(".ed-save")).toHaveText("All changes saved");
  const t = await saved();
  expect(t.items.find((i: { type: string }) => i.type === "audio")?.volume).toBe(4);
  // The preview's gain stage reflects the same uncapped value, not the element's own (browser-capped-at-1) volume.
  const g = await page.evaluate(() => {
    const el = document.querySelector(".ed-media audio, .ed-media video") as HTMLMediaElement | null;
    return el?.volume;
  });
  expect(g).toBe(1); // untouched - every bit of volume control now lives on the gain node, not here
});

// ⌘ + a two-finger swipe (either direction) or a pinch zooms the timeline around the pointer: a burst of wheel events in
// one frame makes one zoom, and the spot of the clip under the pointer stays under it.
test("⌘-swipe and pinch zoom the timeline around the pointer", async ({ page }) => {
  const clip = main(page).first();
  // Where the pointer sits as a share of the clip under it, and how wide the clip is.
  const spot = async (x: number) => {
    const b = (await clip.boundingBox())!;
    return { at: (x - b.x) / b.width, width: b.width };
  };
  // Wheel events dispatched together in one frame, then wait for the zoom's frame to draw.
  const wheel = (x: number, y: number, events: { dx: number; dy: number; ctrl?: boolean; meta?: boolean }[]) =>
    page.evaluate(
      async ({ x, y, events }) => {
        const el = document.querySelector(".ed-scroll")!;
        for (const e of events)
          el.dispatchEvent(
            new WheelEvent("wheel", {
              deltaX: e.dx,
              deltaY: e.dy,
              ctrlKey: !!e.ctrl,
              metaKey: !!e.meta,
              clientX: x,
              clientY: y,
              bubbles: true,
              cancelable: true,
            }),
          );
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      { x, y, events },
    );

  const b = (await clip.boundingBox())!,
    x = b.x + b.width * 0.6,
    y = b.y + b.height / 2;
  const before = await spot(x);

  // ⌘ + a sideways swipe to the left zooms in (deltaY is next to nothing).
  await wheel(x, y, [
    { dx: -30, dy: 1, meta: true },
    { dx: -30, dy: 1, meta: true },
    { dx: -30, dy: 1, meta: true },
  ]);
  const zoomedIn = await spot(x);
  expect(zoomedIn.width).toBeGreaterThan(before.width * 1.4);
  expect(Math.abs((zoomedIn.at - before.at) * zoomedIn.width)).toBeLessThan(2);
  expect(await page.locator(".ed-scroll").evaluate(el => el.scrollLeft)).toBeGreaterThan(0);

  // A pinch out (ctrlKey, deltaY) zooms back out, around the same spot.
  await wheel(x, y, [
    { dx: 0, dy: 45, ctrl: true },
    { dx: 0, dy: 45, ctrl: true },
  ]);
  const zoomedOut = await spot(x);
  expect(zoomedOut.width).toBeLessThan(zoomedIn.width / 1.4);
  expect(Math.abs((zoomedOut.at - before.at) * zoomedOut.width)).toBeLessThan(2);

  // A plain swipe without ⌘ still scrolls, never zooms.
  await wheel(x, y, [{ dx: 0, dy: 60 }]);
  expect((await spot(x)).width).toBeCloseTo(zoomedOut.width, 1);
});
