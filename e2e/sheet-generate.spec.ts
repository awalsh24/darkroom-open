// A character sheet has a Generate button under its prompt, like every other picture. Clicking it draws the
// sheet (the mock image model in test mode), which then waits for Approve.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();

test.beforeEach(async ({ page }) => {
  await seed();
  await writeFilm({
    ...(await film()),
    character: { name: "Ren", sheetPrompt: "Ren, tall." },
    props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A tin soldier." }],
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("Generate under the sheet prompt draws the sheet, ready to approve", async ({ page }) => {
  await step(page, "Characters");
  const gen = page.locator('[data-editor="char:main"]').getByRole("button", { name: /^Generate\b/ });
  await expect(gen).toBeEnabled();
  await gen.click();
  await expect.poll(async () => (await film()).character.sheet).toMatch(/^refs\/character/);
  await expect(page.getByRole("button", { name: /Generate again/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "✓ Approve" }).first()).toBeVisible();
  await page.screenshot({ path: "test-results/sheet-generate.png" });
});

test("a prop has the same card and buttons as a character", async ({ page }) => {
  await step(page, "Characters");
  await page.getByRole("group", { name: "Props" }).getByRole("button", { name: "Toy soldier", exact: true }).click();
  const editor = page.locator('[data-editor="prop:toy"]');
  await expect(editor.getByText("Prop 1 of 1")).toBeVisible();
  await expect(editor.getByText("No sheet yet")).toBeVisible();
  // An empty picture takes an upload or a paste right there.
  await expect(editor.locator(".stage").getByRole("button", { name: "Upload" })).toBeVisible();
  await expect(editor.locator(".stage").getByRole("button", { name: "Paste" })).toBeVisible();
  await editor.getByRole("button", { name: /^Generate\b/ }).click();
  await expect.poll(async () => (await film()).props[0].sheet).toMatch(/^refs\/prop-toy/);
  await expect(editor.getByRole("button", { name: "✓ Approve" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "↻ Update this image" })).toBeVisible();
  // Once there's a picture, its ⋯ replaces or removes it.
  await editor.locator(".stage").hover();
  await editor.getByRole("button", { name: "More for this sheet" }).click();
  for (const item of ["Replace with an upload", "Replace with a paste", "Remove this sheet"])
    await expect(page.getByRole("menuitem", { name: item })).toBeVisible();
  await page.getByRole("menuitem", { name: "Remove this sheet" }).click();
  await expect.poll(async () => (await film()).props[0].sheet).toBeFalsy();
  await page.screenshot({ path: "test-results/prop-sheet.png" });
});

// "Update this image" attaches the sheet to the same prompt box and empties the picture; Cancel puts
// everything back; Update makes a new version and the earlier one is still there behind ‹.
test("Update this image attaches the sheet, and Update makes a new version", async ({ page }) => {
  await step(page, "Characters");
  const editor = page.locator('[data-editor="char:main"]');
  await editor.getByRole("button", { name: /^Generate\b/ }).click();
  await expect.poll(async () => (await film()).character.sheet).toMatch(/^refs\/character/);
  const first = (await film()).character.sheet;

  await editor.getByRole("button", { name: "↻ Update this image" }).click();
  const box = editor.getByRole("textbox", { name: "What to change" });
  await expect(box).toBeFocused();
  await expect(editor.locator(".pc-chip.is-pinned img")).toBeVisible();
  await expect(editor.locator(".stage img")).toHaveCount(0);
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(editor.getByRole("textbox", { name: "Sheet prompt" })).toHaveValue("Ren, tall.");
  await expect(editor.locator(".stage img")).toBeVisible();

  await editor.getByRole("button", { name: "↻ Update this image" }).click();
  await box.fill("Make the jacket dark green.");
  await editor.getByRole("button", { name: /^Update\b/ }).click();
  await expect.poll(async () => (await film()).character.sheet).not.toBe(first);
  await expect(editor.locator(".stage-count")).toHaveText("2 / 2");
  await expect(editor.getByRole("textbox", { name: "Sheet prompt" })).toHaveValue("Ren, tall.");
  await editor.locator(".stage").hover();
  await editor.getByRole("button", { name: "Earlier version" }).click();
  await expect(editor.getByRole("button", { name: "Use this version" })).toBeVisible();
});

test("the prompt box's copy button shows a tick once copied", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await step(page, "Characters");
  const box = page.locator('[data-editor="char:main"] .prompt-composer');
  await box.hover();
  await box.getByRole("button", { name: "Copy prompt" }).click();
  await expect(box.getByRole("button", { name: "Copied" })).toBeVisible();
});

test("the bottom strip drags taller and remembers it", async ({ page }) => {
  await step(page, "Characters");
  const strip = page.locator(".asset-strip"),
    before = (await strip.boundingBox())!.height;
  const handle = page.locator(".strip-handle"),
    h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y - 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await strip.boundingBox())!.height).toBeGreaterThan(before + 60);
  await page.reload();
  await expect
    .poll(async () => (await page.locator(".asset-strip").boundingBox())!.height)
    .toBeGreaterThan(before + 60);
  await page.locator(".strip-handle").dblclick();
  await expect
    .poll(async () => Math.round((await page.locator(".asset-strip").boundingBox())!.height))
    .toBe(Math.round(before));
});

// Shrinking the strip shrinks its tiles, which would otherwise let the browser clamp the row's scroll
// position and never give it back; collapsing and reopening it later (a separate drag) must still come back to
// the same place.
test("collapsing and reopening the strip doesn't move its horizontal scroll", async ({ page }) => {
  await writeFilm({
    ...(await film()),
    cast: Array.from({ length: 24 }, (_, i) => ({ id: `cast${i}`, name: `Cast ${i}`, sheetPrompt: "A person." })),
  });
  await page.reload();
  await step(page, "Characters");
  const row = page.locator(".asset-strip .tl-row");
  await expect(row).toBeVisible();
  await row.evaluate(el => (el.scrollLeft = el.scrollWidth - el.clientWidth));
  const scrolled = await row.evaluate(el => el.scrollLeft);
  expect(scrolled).toBeGreaterThan(40);

  const drag = async (dy: number) => {
    const h = (await page.locator(".strip-handle").boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2, h.y + dy, { steps: 5 });
    await page.mouse.up();
  };
  await drag(300); // collapse it
  await expect(page.locator("html.strip-collapsed")).toHaveCount(1);
  await drag(-300); // a separate, later gesture: expand it back out
  await expect(page.locator("html.strip-collapsed")).toHaveCount(0);
  await expect.poll(async () => row.evaluate(el => el.scrollLeft)).toBe(scrolled);
});

// A character or prop is deleted from its tile on the bottom strip (✕ on hover), after a confirmation; the lead
// has no ✕. The strip and the editor call a character by the same name.
test("a character is deleted from its strip tile after confirming", async ({ page }) => {
  await writeFilm({
    ...(await film()),
    cast: [{ id: "mike", name: "Mike", sheetPrompt: "Mike, short." }],
  });
  await page.reload();
  await step(page, "Characters");
  const strip = page.getByRole("navigation", { name: "Look, characters and props" });
  await expect(strip.getByRole("button", { name: "Delete Ren" })).toHaveCount(0);
  const mike = strip.getByRole("group", { name: "Characters" }).getByRole("button", { name: "Mike", exact: true });
  await mike.click();
  await expect(page.locator('[data-editor="char:mike"] .studio-head')).toContainText("Mike");

  const ask = page.getByRole("alertdialog", { name: "Are you sure you want to delete this character?" });
  await mike.hover();
  await strip.getByRole("button", { name: "Delete Mike" }).click();
  await expect(ask).toBeVisible();
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  expect((await film()).cast.map((c: { id: string }) => c.id)).toEqual(["mike"]);

  await mike.hover();
  await strip.getByRole("button", { name: "Delete Mike" }).click();
  await ask.getByRole("button", { name: "Delete character" }).click();
  await expect.poll(async () => (await film()).cast.length).toBe(0);
});
