// The style row at the foot of the sheet's prompt box (plan 07, option B). Folded it names the style; Change
// shows the exact text sent; typing makes it this sheet's own, Save as a style names it, Reset goes back to the film's.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();

test.beforeEach(async ({ page }) => {
  await seed();
  await writeFilm({
    ...(await film()),
    style: "Bible text.",
    styles: { dream: { image: "Dream text.", motion: "" } },
    character: { name: "Ren", sheetPrompt: "Ren, tall." },
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("a sheet's style can be changed, saved as a style, picked and reset from its prompt box", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await step(page, "Characters");
  const editor = page.locator('[data-editor="char:main"]'),
    bar = editor.locator(".pc-style-row");
  await expect(bar).toContainText("Film style");
  // Only the button opens it, not the whole row.
  await editor.getByRole("button", { name: "Change" }).click();
  const text = editor.getByLabel("Style text");
  await expect(text).toHaveValue("Bible text.");

  // Typing makes it this sheet's own, and that's what is sent.
  await text.fill("Grainy 16mm.");
  await expect(editor.getByRole("button", { name: "Style: Custom for this picture" })).toBeVisible();
  await expect(editor.locator(".pc-style")).toHaveClass(/is-own/);
  await expect.poll(async () => (await film()).character.ownStyle).toBe("Grainy 16mm.");
  await editor.locator(".prompt-composer").hover();
  await editor.getByRole("button", { name: "Copy prompt" }).click();
  await expect(page.getByRole("dialog", { name: "Copy for Gemini" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Style for this sheet, follow exactly: Grainy 16mm.");
  expect(copied).not.toContain("Bible text.");
  await page.keyboard.press("Escape");
  await page.screenshot({ path: "test-results/sheet-style-own.png" });

  // Save as a style: a named style in Film settings, and this sheet uses it.
  await editor.locator(".prompt-composer").screenshot({ path: "test-results/sheet-style-open.png" });
  await editor.getByRole("button", { name: "Save as a style" }).click();
  await editor.locator(".prompt-composer").screenshot({ path: "test-results/sheet-style-save.png" });
  await expect(editor.getByLabel("New style name")).toHaveValue("Ren's style");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(async () => {
      const f = await film();
      return [f.styles?.["Ren's style"]?.image, f.character.style, f.character.ownStyle];
    })
    .toEqual(["Grainy 16mm.", "Ren's style", null]);
  await expect(editor.getByRole("button", { name: "Style: Ren's style" })).toBeVisible();

  // Another saved style is a pick away; Reset goes back to the film's.
  // Darkroom's own menu: it opens on a click, the current one ticked, and closes on a pick.
  await editor.getByRole("button", { name: "Style: Ren's style" }).click();
  const menu = editor.getByRole("listbox", { name: "Style" });
  await expect(menu.getByRole("option", { name: "Ren's style" })).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: "test-results/sheet-style-menu.png", animations: "disabled" });
  await menu.getByRole("option", { name: "dream" }).click();
  await expect(menu).toBeHidden();
  await expect(text).toHaveValue("Dream text.");
  await expect.poll(async () => (await film()).character.style).toBe("dream");
  // The keyboard works too: ↓ opens it, ↑ moves, Enter picks, Esc closes only the menu.
  const trigger = editor.getByRole("button", { name: "Style: dream" });
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await editor.getByRole("button", { name: "Reset" }).click();
  await expect(text).toHaveValue("Bible text.");
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(text).toBeHidden();
  await expect(bar).toContainText("Film style");
  await editor.locator(".prompt-composer").screenshot({ path: "test-results/sheet-style-folded.png" });
  await expect
    .poll(async () => {
      const c = (await film()).character;
      return [c.style ?? null, c.ownStyle ?? null];
    })
    .toEqual([null, null]);
});

test("a style a sheet uses is locked in Film settings", async ({ page }) => {
  await writeFilm({ ...(await film()), character: { name: "Ren", sheetPrompt: "Ren, tall.", style: "dream" } });
  await page.reload();
  await step(page, "Characters");
  await expect(page.locator('[data-editor="char:main"] .pc-style-name')).toHaveText("dream");
  await page
    .locator('[data-editor="char:main"] .prompt-composer')
    .screenshot({ path: "test-results/sheet-style-named.png" });
  await page
    .getByRole("button", { name: /Film settings|Name, frame/ })
    .first()
    .click();
  await page.getByRole("navigation").getByRole("button", { name: "Style" }).click();
  await expect(page.getByRole("button", { name: "Delete dream" })).toBeDisabled();
  await expect(page.locator(".fs-style .note")).toHaveText("Ren");
});
