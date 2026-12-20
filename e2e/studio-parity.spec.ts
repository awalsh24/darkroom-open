// Every button on the Characters page, clicked the same way on Locations: one list of clicks runs against a
// character and against a location, so a difference between the two pages fails here.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

// What these tests read back from the saved film.
interface SavedItem {
  name?: string;
  desc?: string;
  sheet?: string | null;
  still?: { file: string | null };
  sheetRefs?: unknown;
}
interface SavedFilm {
  cast: SavedItem[];
  locations: SavedItem[];
}

interface Subject {
  page: string; // the step button
  key: string; // data-editor
  strip: string; // the strip's name for this item
  stripDelete: string; // the strip tile's ✕
  noun: string; // what Delete asks about
  what: string; // the stage's word: "sheet", "picture"
  selfTile: string; // its own tile in the row under the picture
  row: string; // the row's label
  film: (p: SavedFilm) => SavedItem; // this item in the saved film
}

const SUBJECTS: Subject[] = [
  {
    page: "Characters",
    key: "char:kid",
    strip: "Kid",
    stripDelete: "Delete Kid",
    noun: "character",
    what: "sheet",
    selfTile: "Sheet",
    row: "Sheet and views",
    film: p => p.cast[0],
  },
  {
    page: "Locations",
    key: "loc:room",
    strip: "Main",
    stripDelete: "Delete Room",
    noun: "location",
    what: "picture",
    selfTile: "Main",
    row: "Angles and views",
    film: p => p.locations[0],
  },
];

test.beforeEach(async ({ page }) => {
  await seed();
  const p = await film();
  await writeFilm({
    ...p,
    character: { name: "Ren", sheetPrompt: "Ren, tall." },
    cast: [{ id: "kid", name: "Kid", sheetPrompt: "Kid, small." }],
    locations: [{ ...p.locations[0], still: { ...p.locations[0].still, status: "review" } }],
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

async function open(page: Page, s: Subject) {
  await page.locator("#steps button", { hasText: s.page }).click();
  await page.locator(".asset-strip, nav").getByRole("button", { name: s.strip, exact: true }).first().click();
  const ed = page.locator(`[data-editor="${s.key}"]`);
  await expect(ed).toBeVisible();
  return ed;
}

// Darkroom's own "Are you sure?" opens; Cancel keeps the item.
async function asksBeforeDeleting(page: Page, s: Subject, click: () => Promise<void>) {
  await click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText(`Are you sure you want to delete this ${s.noun}?`);
  await expect(ask.getByRole("button", { name: `Delete ${s.noun}` })).toBeVisible();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeHidden();
  await expect(page.locator(`[data-editor="${s.key}"]`)).toBeVisible();
}

for (const s of SUBJECTS)
  test(`${s.page}: every studio button works the same way`, async ({ page }) => {
    let ed = await open(page, s);

    // Generate (twice: two new versions), then step back and use the first of them.
    const inUse = async () => {
      const it = s.film(await film());
      return (it.still ? it.still.file : it.sheet) ?? null; // a film written without one has no sheet field yet
    };
    const v0 = await inUse();
    await ed.locator(".studio-go").click();
    await expect.poll(inUse).not.toBe(v0);
    const v1 = await inUse();
    await ed.getByRole("button", { name: /^Generate again/ }).click();
    await expect.poll(inUse).not.toBe(v1);
    await ed.getByRole("button", { name: "Earlier version" }).click();
    await ed.getByRole("button", { name: "Use this version" }).click();
    await expect.poll(inUse).toBe(v1);

    // Rename from the title.
    await ed.getByRole("button", { name: "Rename" }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Renamed");
    await page.keyboard.press("Enter");
    await expect.poll(async () => s.film(await film()).name).toBe("Renamed");
    s.stripDelete = "Delete Renamed";

    // The picture's own ⋯.
    await ed.getByRole("button", { name: `More for this ${s.what}` }).click();
    for (const item of ["Replace with an upload", "Replace with a paste", `Remove this ${s.what}`])
      await expect(page.getByRole("menuitem", { name: item })).toBeVisible();
    await page.keyboard.press("Escape");

    // A reference attached from the picker, given what it's for (in the Lightbox its chip opens to), then taken off.
    const box = ed.locator(".prompt-composer");
    await box.getByRole("button", { name: "+ Add a reference" }).click();
    await page.getByRole("dialog", { name: "Add a reference" }).getByRole("option").nth(1).click(); // the first is Upload
    await expect(box.locator(".pc-chip:not(.is-pinned)")).toHaveCount(1);
    await box.locator(".pc-chip:not(.is-pinned) .pc-thumb").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("the same light");
    await expect.poll(async () => JSON.stringify(s.film(await film()).sheetRefs)).toContain("the same light");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await box.locator(".pc-chip:not(.is-pinned)").hover();
    await box.locator(".pc-chip:not(.is-pinned) .pc-x").click();
    await expect.poll(async () => s.film(await film()).sheetRefs).toEqual([]);

    // Copy prompt opens Copy for Gemini over the page.
    await box.locator(".pc-copy").click();
    await expect(page.locator(".cs[role=dialog]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".cs[role=dialog]")).toBeHidden();

    // Its style.
    await ed.getByRole("button", { name: "Change" }).click();
    await expect(ed.getByRole("textbox", { name: "Style text" })).toBeVisible();
    await ed.getByRole("button", { name: "Done" }).click();

    // Reject opens the dialog; Submit with a typed reason; Undo reject; then Approve and take it back.
    await ed.getByRole("button", { name: "✕ Reject" }).click();
    const rejectDialog = page.getByRole("dialog", { name: "Why is this rejected?" });
    await rejectDialog.getByRole("textbox", { name: "Why it was rejected" }).fill("layout");
    await rejectDialog.getByRole("button", { name: "Submit" }).click();
    await expect(ed.locator(".stage-tag.is-rejected")).toBeVisible();
    await ed.getByRole("button", { name: "Undo reject" }).click();
    await ed.getByRole("button", { name: "✓ Approve" }).click();
    await expect(ed.getByRole("button", { name: "✓ Approved" })).toBeVisible();
    await ed.getByRole("button", { name: "✓ Approved" }).click();
    await expect(ed.getByRole("button", { name: "✓ Approve" })).toBeVisible();

    // Update this image: the box asks what to change; Cancel goes back.
    await ed.getByRole("button", { name: "↻ Update this image" }).click();
    await expect(ed.getByRole("textbox", { name: "What to change" })).toBeFocused();
    await ed.getByRole("button", { name: "Cancel" }).click();
    await expect(ed.getByRole("button", { name: "↻ Update this image" })).toBeVisible();

    // Notes.
    await ed.locator(".studio-notes > summary").click();
    await ed.locator(".studio-notes textarea").fill("Some notes.");
    await expect.poll(async () => s.film(await film()).desc).toBe("Some notes.");

    // "+ View" makes a view and opens it; its own tile goes back.
    await ed.getByLabel(s.row).getByRole("button", { name: "Add a view" }).click();
    const view = page.locator(`[data-editor^="view:${s.key.replace("char:", "char:")}:"]`);
    await expect(view).toBeVisible();
    await view.getByLabel(s.row).getByRole("button", { name: s.selfTile, exact: true }).click();
    ed = page.locator(`[data-editor="${s.key}"]`);
    await expect(ed).toBeVisible();
    await page.screenshot({ path: `test-results/parity-${s.page.toLowerCase()}.png` });

    // Delete asks first, from the picture's own ⋯ (the only one now) and from its strip tile.
    await asksBeforeDeleting(page, s, async () => {
      await ed.getByRole("button", { name: `More for this ${s.what}` }).click();
      await page.getByRole("menuitem", { name: `Delete ${s.noun}` }).click();
    });
    await asksBeforeDeleting(page, s, async () => {
      const tile = page.getByRole("button", { name: s.stripDelete });
      await tile.focus();
      await tile.click({ force: true });
    });
  });
