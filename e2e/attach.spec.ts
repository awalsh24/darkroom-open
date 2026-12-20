// One "attach a picture" control: a character sheet, a frame and a location each pick from every picture in the
// film the same way, and what is picked is saved with its role.
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";
import { E2E_ROOT } from "./env.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();

// A sheet's prompt box: "+ Add a reference" opens the same picker; what's picked sits on the box as a picture.
async function addRef(page: Page, editor: string, search: string, shot?: string) {
  const box = page.locator(`[data-editor="${editor}"] .prompt-composer`);
  await box.getByRole("button", { name: "+ Add a reference" }).click();
  const picker = page.getByRole("dialog", { name: "Add a reference" });
  await expect(picker).toBeVisible();
  await picker.getByPlaceholder("Search pictures…").fill(search);
  if (shot) await page.screenshot({ path: shot });
  await picker.getByRole("option", { name: search }).first().click();
  await expect(picker).toBeHidden();
  return box;
}

test.beforeEach(async ({ page }) => {
  await seed();
  const assets = path.join(E2E_ROOT, "test-film", "assets");
  fs.mkdirSync(path.join(assets, "refs"), { recursive: true });
  fs.copyFileSync(path.join(assets, "settings", "room.png"), path.join(assets, "refs", "kid.png"));
  await writeFilm({
    ...(await film()),
    character: { name: "Ren", sheetPrompt: "Ren, tall." },
    cast: [{ id: "kid", name: "Kid", sheet: "refs/kid.png", sheetPrompt: "Kid, small." }],
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("a character sheet attaches another character's sheet with what it's for", async ({ page }) => {
  await step(page, "Characters");
  const box = await addRef(page, "char:main", "Kid's sheet", "test-results/attach-picker-sheet.png");
  const chip = box.locator(".pc-chip", { has: page.getByRole("button", { name: "View Kid's sheet" }) });
  await expect(chip).toBeVisible();
  // Clicking the chip opens it in the Lightbox; the caption field (what to take from it) lives in there, not on
  // the chip itself.
  await chip.getByRole("button", { name: "View Kid's sheet" }).click();
  const dialog = page.getByRole("dialog", { name: "Kid's sheet" });
  await dialog.getByRole("textbox", { name: "What to take from Kid's sheet" }).fill("same jacket, not the person");
  await expect
    .poll(async () => (await film()).character.sheetRefs)
    .toEqual([{ id: "sheet:kid", role: "same jacket, not the person" }]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await chip.hover();
  await box.getByRole("button", { name: "Stop sending Kid's sheet" }).click();
  await expect.poll(async () => (await film()).character.sheetRefs).toEqual([]);
});

test("a frame attaches any picture in the film from the same picker", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".shot-timeline .tl-pick").first().click();
  await addRef(page, "kf:1", "Shot 2", "test-results/attach-picker-frame.png");
  await expect.poll(async () => (await film()).shots[0].refs).toEqual([{ file: "keyframes/2.png", caption: "" }]);
});

test("a location's prompt box attaches a picture, and its row adds a view, the same way as a sheet's", async ({
  page,
}) => {
  await step(page, "Locations");
  // What draws it: on its prompt box, as on a sheet's.
  await addRef(page, "loc:room", "Shot 3", "test-results/attach-picker-location.png");
  await expect.poll(async () => (await film()).locations[0].sheetRefs).toEqual(["file:keyframes/3.png"]);
  // A view sent with every shot here: "+ View" under the picture makes an empty one and opens it; its empty stage
  // takes a picture the film already has.
  const row = page.locator('[data-editor="loc:room"]').getByLabel("Angles and views");
  await row.getByRole("button", { name: "Add a view" }).click();
  const view = page.locator('[data-editor^="view:loc:room:"]');
  await expect(view.locator(".studio-meta")).toHaveText("Room · View 1 of 1");
  await view.getByRole("button", { name: "From the film" }).click();
  const picker = page.getByRole("dialog", { name: "Choose a picture" });
  await picker.getByPlaceholder("Search pictures…").fill("Shot 2");
  await picker.getByRole("option", { name: "Shot 2" }).first().click();
  await expect
    .poll(async () => (await film()).locations[0].refs.map((r: { file: string }) => r.file))
    .toEqual(["keyframes/2.png"]);
  // Named from its title, which is what the shots are told it shows.
  await view.getByRole("button", { name: "Rename" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("the view from the door");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await film()).locations[0].refs.map((r: { caption: string }) => r.caption))
    .toEqual(["the view from the door"]);
});

test("a prop sheet attaches a character's sheet and an upload, each saved with what it's for", async ({ page }) => {
  const assets = path.join(E2E_ROOT, "test-film", "assets");
  fs.copyFileSync(path.join(assets, "settings", "room.png"), path.join(assets, "refs", "character.png"));
  await writeFilm({
    ...(await film()),
    character: { name: "Ren", sheet: "refs/character.png", sheetPrompt: "Ren, tall." },
    props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A small toy soldier." }],
  });
  await page.reload();
  await step(page, "Characters");
  await page
    .getByRole("navigation", { name: "Look, characters and props" })
    .getByRole("group", { name: "Props" })
    .getByRole("button", { name: "Toy soldier", exact: true })
    .click();
  const box = await addRef(page, "prop:toy", "Ren's sheet");
  await box.getByRole("button", { name: "View Ren's sheet" }).click();
  const dialog = page.getByRole("dialog", { name: "Ren's sheet" });
  await dialog
    .getByRole("textbox", { name: "What to take from Ren's sheet" })
    .fill("the toy is a small figure of this character");
  await expect
    .poll(async () => (await film()).props[0].sheetRefs)
    .toEqual([{ id: "sheet:main", role: "the toy is a small figure of this character" }]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await box.locator('input[type="file"]').setInputFiles(path.join(assets, "settings", "room.png"));
  await expect(box.getByRole("button", { name: "View Uploaded picture" })).toBeVisible();
  await expect.poll(async () => (await film()).props[0].sheetRefs.length).toBe(2);
  const upload = (await film()).props[0].sheetRefs[1].id.replace(/^file:/, "");
  expect(fs.existsSync(path.join(assets, upload))).toBe(true);
  await box.screenshot({ path: "test-results/prop-attachments.png" });
});

test("every thumbnail in the Characters strip is named for what it opens, its status said apart", async ({ page }) => {
  await writeFilm({
    ...(await film()),
    props: [{ id: "toy", name: "Toy soldier", sheetPrompt: "A small toy soldier." }],
  });
  await page.reload();
  await step(page, "Characters");
  const strip = page.getByRole("navigation", { name: "Look, characters and props" });
  const names = await strip.locator(".strip-name").allTextContents();
  expect(names).toEqual(expect.arrayContaining(["Ren", "Kid", "Toy soldier"]));
  for (const name of names) await expect(strip.getByRole("button", { name, exact: true })).toHaveCount(1);
  const kid = strip.getByRole("group", { name: "Characters" }).getByRole("button", { name: "Kid", exact: true });
  await expect(kid).toHaveAccessibleDescription("Sheet: Needs review");
  const toy = strip.getByRole("group", { name: "Props" }).getByRole("button", { name: "Toy soldier", exact: true });
  await expect(toy).toHaveAccessibleDescription("Sheet: Empty");
  await toy.click();
  await expect(toy).toHaveAttribute("aria-current", "true");
});

// A tile from the bottom strip dragged onto a prompt box sends that picture with the prompt.
test("dragging a strip tile onto the prompt box attaches its picture", async ({ page }) => {
  await step(page, "Characters");
  const kid = page
    .getByRole("navigation", { name: "Look, characters and props" })
    .getByRole("group", { name: "Characters" })
    .getByRole("button", { name: "Kid", exact: true });
  await kid.dragTo(page.locator('[data-editor="char:main"] .prompt-composer'));
  await expect.poll(async () => (await film()).character.sheetRefs).toEqual(["sheet:kid"]);
});

// Props are put on shots from Frames, not ticked on Characters. A prop's sheet attached to a frame joins as the
// shot's prop (drawn as exactly that object, and sent with its last frame too), not as a plain extra picture.
test("a prop's sheet attached on Frames becomes the shot's prop", async ({ page }) => {
  const assets = path.join(E2E_ROOT, "test-film", "assets");
  fs.copyFileSync(path.join(assets, "settings", "room.png"), path.join(assets, "refs", "toy.png"));
  await writeFilm({
    ...(await film()),
    props: [{ id: "toy", name: "Toy soldier", sheet: "refs/toy.png", sheetPrompt: "A tin soldier." }],
  });
  await page.reload();
  await step(page, "Frames");
  await page.locator(".shot-timeline .tl-pick").first().click();
  const box = await addRef(page, "kf:1", "Toy soldier");
  await expect.poll(async () => (await film()).shots[0].props).toEqual(["toy"]);
  expect((await film()).shots[0].refs).toEqual([]);
  await expect(box.locator(".pc-chip", { hasText: "Toy soldier" })).toBeVisible();
});
