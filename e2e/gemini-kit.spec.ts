// Copy for Gemini (the inline Gemini kit before): after Copy prompt, a sheet over the page lists the prompt and
// each picture to attach, in order, each with its own Copy (a clipboard holds one picture at a time). "Save all, in
// order" saves every picture, named so they sort in the order Gemini needs them.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test, type Download } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";
import { E2E_ROOT } from "./env.js";

const ASSETS = path.join(E2E_ROOT, "test-film", "assets");

// Two extra pictures in different colors, so each saved file can be matched to the picture it came from.
function picture(rel: string, color: string) {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:s=320x180`, "-frames:v", "1", path.join(ASSETS, rel)]); // prettier-ignore
}

test.beforeEach(async ({ page }) => {
  await seed();
  picture("keyframes/red.png", "red");
  picture("keyframes/blue.png", "blue");
  const p = await film();
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) =>
      s.id === 3
        ? {
            ...s,
            refs: [
              { file: "keyframes/red.png", caption: "the red door" },
              { file: "keyframes/blue.png", caption: "the blue lamp" },
            ],
          }
        : s,
    ),
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
});

test("Save all, in order saves every picture to attach, named so they sort in Gemini's order", async ({ page }) => {
  const want = (await page.request.get("/api/projects/test-film/frames/kf/3/prompt").then(r => r.json())).files.filter(
    (f: { file: string | null }) => f.file,
  ) as { label: string; file: string }[];
  expect(want.length).toBeGreaterThanOrEqual(3); // the setting picture and the two attached pictures

  await page.goto("/#/test-film/frames?shot=3");
  await page.locator('[data-editor="kf:3"] .pc-copy').click();
  const kit = page.getByRole("dialog", { name: "Copy for Gemini" });
  await expect(kit.locator(".cs-list img")).toHaveCount(want.length);

  const downloads: Download[] = [];
  page.on("download", d => downloads.push(d));
  await kit.getByRole("button", { name: "Save all, in order" }).click();
  await expect.poll(() => downloads.length).toBe(want.length);
  await page.waitForTimeout(500); // no extra downloads trail in
  expect(downloads).toHaveLength(want.length);

  // Saved in order, and the names sort in that same order, each numbered from 1.
  const names = downloads.map(d => d.suggestedFilename());
  expect([...names].sort()).toEqual(names);
  names.forEach((n, i) =>
    expect(n).toMatch(new RegExp(`^shot-3-gemini-${String(i + 1).padStart(2, "0")}-[a-z0-9-]+\\.png$`)),
  );
  expect(new Set(names).size).toBe(names.length);

  // Each file is the picture in that place in the kit.
  for (const [i, d] of downloads.entries()) {
    const saved = fs.readFileSync((await d.path()) as string);
    expect(saved.equals(fs.readFileSync(path.join(ASSETS, want[i].file))), `file ${i + 1}: ${want[i].label}`).toBe(
      true,
    );
  }
  await kit.screenshot({ path: "test-results/gemini-kit-save-all.png" });
});

test("a kit with nothing to attach has no Save all button", async ({ page }) => {
  await page.goto("/#/test-film/locations");
  await page.locator('[data-editor="loc:room"] .pc-copy').click();
  const kit = page.getByRole("dialog", { name: "Copy for Gemini" });
  await expect(kit).toContainText("Nothing to attach");
  await expect(kit.getByRole("button", { name: "Save all, in order" })).toHaveCount(0);
});

test("Copy for Gemini opens over the page without moving it, copies each picture, and closes with Esc", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/#/test-film/frames?shot=3");
  const box = page.locator('[data-editor="kf:3"] .prompt-composer');
  await box.hover();
  const before = (await box.boundingBox())!;
  await box.locator(".pc-copy").click();
  const kit = page.getByRole("dialog", { name: "Copy for Gemini" });
  await expect(kit.getByRole("button", { name: "the prompt copied. Copy again" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("door"); // the prompt went first
  expect((await box.boundingBox())!.y).toBe(before.y);

  // The second picture: its Copy puts that picture, as a PNG, on the clipboard and ticks it.
  await kit.getByRole("button", { name: /^Copy .*the red door/ }).click();
  await expect(kit.getByRole("button", { name: /the red door\) copied\. Copy again/ })).toBeVisible();
  const types = await page.evaluate(async () => (await navigator.clipboard.read())[0].types);
  expect(types).toContain("image/png");
  await expect(kit.locator("li.on")).toContainText("the red door");

  await page.keyboard.press("Escape");
  await expect(kit).toHaveCount(0);
});

test("the Characters page scrolls back to its top when it's taller than the window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto("/#/test-film/characters");
  const center = page.locator(".content.step-characters .ws-center");
  await expect(page.locator(".studio")).toBeVisible();
  await center.evaluate(el => el.scrollTo(0, el.scrollHeight));
  await center.evaluate(el => el.scrollTo(0, 0));
  const top = await page.locator(".studio .studio-head").boundingBox(),
    area = await center.boundingBox();
  expect(top!.y).toBeGreaterThanOrEqual(area!.y);
});
