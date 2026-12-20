// The Walkthrough button in the film bar: every shot over any page, with its picture as it stands (an empty box before
// a frame), editable, and closing with Esc leaves you on the same page and shot. Its edits wait for Save: ✕ or
// Esc with something unsaved asks first.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

const openWalk = async (page: Page) => {
  await page.locator(".topbar button", { hasText: "Walkthrough" }).click();
  const over = page.locator(".walk-over");
  await expect(over.locator(".shot-card")).toHaveCount(4);
  return over;
};
const ask = (page: Page) => page.getByRole("alertdialog", { name: "Unsaved changes" });

test("the Walkthrough opens over Frames, edits a voiceover, and closes back to the same shot", async ({ page }) => {
  await page.locator("#steps button", { hasText: "Frames" }).click();
  await page.locator(".shot-timeline .tl-pick").nth(1).click();
  const shot = await page.locator(".shot-timeline .tl-shot.on .tl-pick").getAttribute("title");
  const over = await openWalk(page);
  await expect(over.locator(".shot-pic video")).toHaveCount(1); // shot 1 has a clip
  await expect(over.locator(".shot-pic img").first()).toBeVisible(); // the others show their frame
  await page.keyboard.press("ArrowRight"); // the strip underneath stays put
  await over.locator(".vo").nth(2).fill("NARRATOR: A new line.");
  await over.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await film()).shots[2].vo, { timeout: 5000 }).toBe("NARRATOR: A new line.");
  await page.locator("body").press("Escape");
  await page.keyboard.press("Escape");
  await expect(over).toHaveCount(0);
  expect(await page.locator(".shot-timeline .tl-shot.on .tl-pick").getAttribute("title")).toBe(shot);
});

test("an edit is held until Save, and Save keeps the Walkthrough open with nothing left to save", async ({ page }) => {
  const over = await openWalk(page),
    save = over.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await over.locator(".vo").nth(1).fill("HERO: Held.");
  await over.locator(".shot-name").nth(3).fill("Renamed");
  await expect(save).toBeEnabled();
  // Well past the autosave delay, and still not on disk.
  await page.waitForTimeout(1500);
  expect((await film()).shots[1].vo || "").toBe("");
  await save.click();
  await expect.poll(async () => (await film()).shots[1].vo, { timeout: 5000 }).toBe("HERO: Held.");
  expect((await film()).shots[3].label).toBe("Renamed");
  await expect(save).toBeDisabled();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await over.getByRole("button", { name: "Close (Esc)" }).click();
  await expect(ask(page)).toHaveCount(0);
  await expect(over).toHaveCount(0);
});

test("with no edits, ✕ and Esc close at once", async ({ page }) => {
  let over = await openWalk(page);
  await over.getByRole("button", { name: "Close (Esc)" }).click();
  await expect(over).toHaveCount(0);
  over = await openWalk(page);
  await page.keyboard.press("Escape");
  await expect(over).toHaveCount(0);
  await expect(ask(page)).toHaveCount(0);
});

test("✕ with an unsaved edit asks; Cancel keeps the Walkthrough open with the edit", async ({ page }) => {
  const over = await openWalk(page);
  await over.locator(".vo").nth(2).fill("NARRATOR: Not yet.");
  await over.getByRole("button", { name: "Close (Esc)" }).click();
  const q = ask(page);
  await expect(q).toContainText("You have unsaved changes. Close without saving?");
  await expect(q.getByRole("button")).toHaveText(["Save", "Don't save", "Cancel"]);
  await q.screenshot({ path: "test-results/walkthrough-unsaved-prompt.png" });
  await page.screenshot({ path: "test-results/walkthrough-unsaved-prompt-page.png" });
  await q.getByRole("button", { name: "Cancel" }).click();
  await expect(q).toHaveCount(0);
  await expect(over).toBeVisible();
  await expect(over.locator(".vo").nth(2)).toHaveValue("NARRATOR: Not yet.");
  // Esc asks too (the first Esc leaves the text box), and Esc again is Cancel.
  await over.locator(".vo").nth(2).focus();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(q).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(q).toHaveCount(0);
  await expect(over).toBeVisible();
});

test("Don't save discards the held edits, including a removed and an added shot", async ({ page }) => {
  const over = await openWalk(page);
  await over.locator(".vo").nth(2).fill("NARRATOR: Thrown away.");
  await over.locator(".add-between").first().click();
  await expect(over.locator(".shot-card")).toHaveCount(5);
  await over.locator(".shot-card").nth(4).locator(".card-x").click();
  // Shot 4 has a picture, so its ✕ asks first (Darkroom's own dialog).
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete shot" }).click();
  await expect(over.locator(".shot-card")).toHaveCount(4);
  await over.getByRole("button", { name: "Close (Esc)" }).click();
  await ask(page).getByRole("button", { name: "Don't save" }).click();
  await expect(over).toHaveCount(0);
  // Reload with nothing pending: the film on disk and on the page is as it was.
  await page.reload();
  await expect(page.locator("#view h1")).toBeVisible();
  const p = await film();
  expect(p.shots.map((s: { id: number }) => s.id)).toEqual([1, 2, 3, 4]);
  expect(p.shots[2].vo || "").toBe("");
  const again = await openWalk(page);
  await expect(again.locator(".vo").nth(2)).toHaveValue("");
});

test("Save in the prompt saves and closes", async ({ page }) => {
  const over = await openWalk(page);
  await over.locator(".shot-name").nth(0).fill("Opening");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await ask(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(over).toHaveCount(0);
  await expect.poll(async () => (await film()).shots[0].label, { timeout: 5000 }).toBe("Opening");
});

// The page takes the film from the server again (as after a job, or any action's reply).
const reloadFilm = (page: Page) =>
  page.evaluate(async () => {
    const store = await import("/js/store.ts" as string);
    await store.reload();
    store.render();
  });

test("a shot that arrives while it's open edits like the others, and + under it adds right after it", async ({
  page,
}) => {
  const over = await openWalk(page);
  await over.locator(".vo").nth(0).fill("HERO: Held while one arrives.");
  const p = await film();
  await writeFilm({
    ...p,
    shots: [p.shots[0], p.shots[1], { ...p.shots[1], id: 5, label: "From elsewhere" }, ...p.shots.slice(2)],
  });
  await reloadFilm(page);
  await expect(over.locator(".shot-card")).toHaveCount(5);
  await expect(over.locator(".shot-name").nth(2)).toHaveValue("From elsewhere");
  await over.locator(".vo").nth(2).fill("NARRATOR: On the new shot.");
  await expect(over.locator(".vo").nth(2)).toHaveValue("NARRATOR: On the new shot.");
  await over.locator(".add-between").nth(3).click(); // under the shot that arrived
  await expect(over.locator(".shot-card")).toHaveCount(6);
  await expect(page.getByText("Added shot 4.", { exact: false })).toBeVisible();
  await over.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await film()).shots.length, { timeout: 5000 }).toBe(6);
  const saved = (await film()).shots;
  expect(saved.slice(0, 3).map((s: { id: number }) => s.id)).toEqual([1, 2, 5]);
  expect(saved[2].vo).toBe("NARRATOR: On the new shot.");
  expect(saved[0].vo).toBe("HERO: Held while one arrives.");
  expect(saved.slice(4).map((s: { id: number }) => s.id)).toEqual([3, 4]);
});

test("a shot that arrives while it's open can be removed there", async ({ page }) => {
  const over = await openWalk(page);
  const p = await film();
  await writeFilm({
    ...p,
    shots: [
      ...p.shots,
      { ...p.shots[3], id: 5, label: "From elsewhere", frame: { file: null, status: "empty", versions: [], gen: 0 } },
    ],
  });
  await reloadFilm(page);
  await expect(over.locator(".shot-card")).toHaveCount(5);
  await over.locator(".shot-card").nth(4).locator(".card-x").click();
  // It only asks when the shot has a picture.
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible()) await ask.getByRole("button", { name: "Delete shot" }).click();
  await expect(over.locator(".shot-card")).toHaveCount(4);
  await over.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(async () => (await film()).shots.map((s: { id: number }) => s.id), { timeout: 5000 })
    .toEqual([1, 2, 3, 4]);
});

test("browser Back to another film and back again keeps the held edits", async ({ page }) => {
  const other = await (await page.request.post("/api/projects", { data: { title: "Other film" } })).json();
  await page.reload();
  await expect(page.locator("#view h1")).toBeVisible();
  const over = await openWalk(page);
  await over.locator(".vo").nth(1).fill("HERO: Still here.");
  const here = await page.evaluate(() => location.hash);
  await page.evaluate(id => (location.hash = `#/${id}/story`), other.id);
  await expect(over.locator(".shot-card")).toHaveCount(0); // the other film has no shots yet
  await page.evaluate(h => (location.hash = h), here);
  await expect(over.locator(".shot-card")).toHaveCount(4);
  await expect(over.locator(".vo").nth(1)).toHaveValue("HERO: Still here.");
  await expect(over.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  expect((await film()).shots[1].vo || "").toBe("");
});
