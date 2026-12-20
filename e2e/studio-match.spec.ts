// Characters and Locations are one editor (plan 08): the same layout and the same buttons, each kind adding
// only what it needs (a character's views, a location's angles, set map and frame tools).
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();
const editor = (page: Page, key: string) => page.locator(`[data-editor="${key}"]`);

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

test("a location is edited in the same studio as a sheet", async ({ page }) => {
  await step(page, "Locations");
  const loc = editor(page, "loc:room");
  await expect(loc).toHaveClass(/studio/);
  await expect(loc.locator(".studio-meta")).toHaveText("Location 1 of 1");
  await expect(loc.locator(".studio-head")).toContainText("Room");
  await expect(loc.getByRole("textbox", { name: "Location prompt" })).toHaveValue("A room.");
  // Approved (the seed's), so Reject waits until the approval is taken back, as on a sheet.
  for (const name of ["✓ Approved", "↻ Update this image", /^Generate again/])
    await expect(loc.getByRole("button", { name })).toBeVisible();
  await page.screenshot({ path: "test-results/studio-location.png" });

  await step(page, "Characters");
  const ren = editor(page, "char:main");
  await expect(ren.locator(".studio-meta")).toHaveText("Character 1 of 1");
  await expect(ren.getByRole("textbox", { name: "Sheet prompt" })).toHaveValue("Ren, tall.");
  await expect(ren.getByRole("button", { name: /^Generate/ })).toBeVisible();
});

test("a location is rejected with a reason and approved as a sheet is", async ({ page }) => {
  await page.goto("about:blank"); // no page open to save over the film written next
  const p = await film();
  await writeFilm({ ...p, locations: [{ ...p.locations[0], still: { ...p.locations[0].still, status: "review" } }] });
  await page.goto("/#/test-film/story");
  await step(page, "Locations");
  const loc = editor(page, "loc:room");
  await loc.getByRole("button", { name: "✕ Reject" }).click();
  const rejectDialog = page.getByRole("dialog", { name: "Why is this rejected?" });
  // Submit stays disabled until a reason is typed; a quick tag inserts a word rather than submitting by itself.
  await expect(rejectDialog.getByRole("button", { name: "Submit" })).toBeDisabled();
  await rejectDialog.getByRole("button", { name: "wrong place/layout" }).click();
  await rejectDialog.getByRole("button", { name: "Submit" }).click();
  await expect.poll(async () => (await film()).locations[0].still.rejected).toBe("settings/room.png");
  await expect(loc.locator(".stage-tag.is-rejected")).toBeVisible();
  await expect
    .poll(async () => (await film()).locations[0].still.rejectReason)
    .toEqual({ reason: "wrong place/layout" });
  await loc.getByRole("button", { name: "Undo reject" }).click();
  await expect.poll(async () => (await film()).locations[0].still.rejected).toBeNull();
  await loc.getByRole("button", { name: "✓ Approve" }).click();
  await expect.poll(async () => (await film()).locations[0].still.status).toBe("approved");
  await expect(loc.getByRole("button", { name: "✓ Approved" })).toBeVisible();
});

test("Cancel and Esc on the Reject dialog leave the picture exactly as it was", async ({ page }) => {
  await page.goto("about:blank"); // no page open to save over the film written next
  const p = await film();
  await writeFilm({ ...p, locations: [{ ...p.locations[0], still: { ...p.locations[0].still, status: "review" } }] });
  await page.goto("/#/test-film/story");
  await step(page, "Locations");
  const loc = editor(page, "loc:room");
  await loc.getByRole("button", { name: "✕ Reject" }).click();
  const rejectDialog = page.getByRole("dialog", { name: "Why is this rejected?" });
  await rejectDialog.getByRole("textbox", { name: "Why it was rejected" }).fill("   "); // whitespace only
  await expect(rejectDialog.getByRole("button", { name: "Submit" })).toBeDisabled();
  await rejectDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(rejectDialog).toBeHidden();
  // Never rejected, so the field is absent (undefined) here, not explicitly nulled by a server round trip.
  await expect.poll(async () => (await film()).locations[0].still.rejected ?? null).toBeNull();

  await loc.getByRole("button", { name: "✕ Reject" }).click();
  await rejectDialog.getByRole("textbox", { name: "Why it was rejected" }).fill("would have rejected it");
  await page.keyboard.press("Escape");
  await expect(rejectDialog).toBeHidden();
  await expect.poll(async () => (await film()).locations[0].still.rejected ?? null).toBeNull();
});

test("a sheet is rejected with a reason as a location is, and its prompt changes can be undone", async ({ page }) => {
  await step(page, "Characters");
  const ren = editor(page, "char:main");
  await ren.getByRole("button", { name: /^Generate/ }).click();
  await expect.poll(async () => (await film()).character.sheet).toMatch(/^refs\/character/);
  await ren.getByRole("button", { name: "✕ Reject" }).click();
  const rejectDialog = page.getByRole("dialog", { name: "Why is this rejected?" });
  await rejectDialog.getByRole("textbox", { name: "Why it was rejected" }).fill("style off, too flat");
  await rejectDialog.getByRole("button", { name: "Submit" }).click();
  await expect.poll(async () => (await film()).character.rejected).toBe((await film()).character.sheet);
  await expect.poll(async () => (await film()).character.rejectReason).toEqual({ reason: "style off, too flat" });
  await page.screenshot({ path: "test-results/studio-sheet-rejected.png" });
  await ren.getByRole("button", { name: "Undo reject" }).click();
  await expect.poll(async () => (await film()).character.rejected).toBeNull();

  // The prompt changed since the sheet was made: Regenerate says so, and Undo puts it back.
  await ren.getByRole("textbox", { name: "Sheet prompt" }).fill("Ren, short.");
  await expect(ren.getByRole("button", { name: /Regenerate with the new prompt/ })).toBeVisible();
  await ren.getByRole("button", { name: "Undo prompt changes" }).click();
  await expect(ren.getByRole("textbox", { name: "Sheet prompt" })).toHaveValue("Ren, tall.");
  await expect(ren.getByRole("button", { name: /^Generate again/ })).toBeVisible();
});

test("a location's angles sit under its picture, and its notes fold holds its angle and set map", async ({ page }) => {
  await step(page, "Locations");
  const row = editor(page, "loc:room").getByLabel("Angles and views");
  await row.getByRole("button", { name: "Add an angle" }).click();
  await expect.poll(async () => (await film()).locations.length).toBe(2);
  const angle = (await film()).locations.find((l: { set: string | null }) => l.set === "room");
  expect(angle).toBeTruthy();
  // The new angle is open, its main location sent for it on the prompt box.
  const it = editor(page, `loc:${angle.id}`);
  await expect(it.locator(".pc-chip.is-pinned")).toContainText("Room");
  await it.getByLabel("Angles and views").getByRole("button", { name: "Main" }).click();
  await expect(editor(page, "loc:room")).toBeVisible();

  await page.getByText("Notes, angle and set map").click();
  await page.locator('[data-editor="loc:room"] .studio-notes textarea').fill("Dusty, lived in.");
  await expect.poll(async () => (await film()).locations[0].desc).toBe("Dusty, lived in.");
  await page.screenshot({ path: "test-results/studio-location-notes.png" });
});

test("a location has its own style from its prompt box", async ({ page }) => {
  await step(page, "Locations");
  const loc = editor(page, "loc:room");
  await loc.getByRole("button", { name: "Change" }).click();
  await loc.getByRole("button", { name: /^Style:/ }).click();
  await page.getByRole("option", { name: "Custom for this picture" }).click();
  await loc.getByRole("textbox", { name: "Style text" }).fill("Grainy 16mm.");
  await expect(loc.getByRole("textbox", { name: "Style text" })).toHaveValue("Grainy 16mm.");
  // The save lands after the typing; under a full parallel run that can take more than the default 5 s.
  await expect.poll(async () => (await film()).locations[0].ownStyle, { timeout: 10000 }).toBe("Grainy 16mm.");
});

// Mock sheets finish before the run wraps up: the page must not lose its run record and crash (it has before).
test("Generate every empty one asks first, then makes the sheets", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await step(page, "Characters");
  await page.getByRole("button", { name: /^Generate 2 empty/ }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("Generate 2 pictures?");
  await ask.getByRole("button", { name: "Generate 2" }).click();
  await expect
    .poll(async () => {
      const p = await film();
      return [!!p.character.sheet, !!p.props[0].sheet];
    })
    .toEqual([true, true]);
  await page.getByRole("button", { name: "Approve 2 in review" }).click();
  await expect
    .poll(async () => {
      const p = await film();
      return [p.character.locked, p.props[0].locked];
    })
    .toEqual([true, true]);
  expect(errors).toEqual([]);
});

test("a look picture has no angles, attached pictures, own style or notes", async ({ page }) => {
  await page.goto("about:blank"); // no page open to save over the film written next
  const p = await film();
  await writeFilm({
    ...p,
    locations: [
      ...p.locations,
      { id: "look-1", name: "Look 1", prompt: "The look.", anchor: true, still: p.locations[0].still },
    ],
  });
  await page.goto("/#/test-film/characters");
  await page
    .getByRole("navigation", { name: "Look, characters and props" })
    .getByRole("button", { name: "Look 1", exact: true })
    .click();
  const look = editor(page, "loc:look-1");
  await expect(look.locator(".studio-meta")).toHaveText("Look picture");
  for (const part of [".views-row", ".pc-style", ".pc-foot", ".studio-notes"])
    await expect(look.locator(part)).toHaveCount(0);
});

test("the side panel on Frames is the same studio, stacked", async ({ page }) => {
  await page.goto("/#/test-film/frames?shot=1");
  await page.locator(".ref-rail").click();
  await page.locator(".ref-pane .strip-edit").first().click({ force: true });
  const panel = page.locator(".side-panel .studio.in-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "More for this picture" }).click();
  await expect(page.getByRole("menuitem", { name: /^Open in Locations page|^Delete/ }).first()).toBeVisible();
});

test("both pages fit a phone's width", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  for (const name of ["Locations", "Characters"]) {
    await step(page, name);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBeLessThanOrEqual(375);
    await page.screenshot({ path: `test-results/studio-${name.toLowerCase()}-phone.png`, fullPage: true });
  }
});

test("Locations with nothing yet says so plainly and adds the first one", async ({ page }) => {
  await page.goto("about:blank"); // no page open to save over the film written next
  const p = await film();
  await writeFilm({ ...p, locations: [], shots: p.shots.map((s: object) => ({ ...s, loc: "" })) });
  await page.goto("/#/test-film/locations");
  const empty = page.getByRole("region", { name: "No locations yet" });
  await expect(empty).toBeVisible();
  await page.screenshot({ path: "test-results/studio-locations-empty.png" });
  await empty.getByRole("button", { name: "+ Add a location" }).click();
  await expect(page.locator(".studio .studio-meta")).toContainText("Location 1 of 1");
  await expect.poll(async () => (await film()).locations.length).toBe(1);
});

test("+ under a character's sheet makes a new view and opens it, the same as an angle", async ({ page }) => {
  await page.goto("about:blank"); // no page open to save over the film written next
  const p = await film();
  await writeFilm({ ...p, character: { ...p.character, sheet: "settings/room.png" } });
  await page.goto("/#/test-film/characters");
  const row = editor(page, "char:main").getByLabel("Sheet and views");
  await row.getByRole("button", { name: "Add a view" }).click();
  const view = page.locator('[data-editor^="view:char:main:"]');
  await expect(view.locator(".studio-meta")).toHaveText("Ren · View 1 of 1");
  // The sheet goes with it, locked on the prompt box; Generate waits for the words.
  await expect(view.locator(".pc-chip.is-pinned")).toContainText("Ren's sheet");
  await expect(view.getByText("Write what this view shows first.")).toBeVisible();
  await view.getByRole("textbox", { name: "View prompt" }).fill("back view");
  await view.getByRole("button", { name: /^Generate/ }).click();
  await expect.poll(async () => (await film()).character.views[0]?.file).toMatch(/^refs\/character-view/);
  await expect
    .poll(async () => (await film()).character.views[0].versions.map((v: { prompt?: string }) => v.prompt))
    .toEqual(["back view"]);
  await page.screenshot({ path: "test-results/studio-char-view.png" });
  // Its tile is marked in the row; the sheet's tile goes back.
  await view.getByLabel("Sheet and views").getByRole("button", { name: "Sheet" }).click();
  await expect(editor(page, "char:main")).toBeVisible();
});
