// The film's design in Film settings (on the Look's "Style words" before): the model each tier uses, with its
// price per second from the model list, the clip avoid list and the named shot styles. Like everything in Film
// settings they wait for "Apply changes", and the page list marks each page with a change.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const settings = (page: Page) => page.getByRole("dialog", { name: "Film settings" });
const open = async (page: Page, name: string) => {
  await page.locator(".topbar .tool-btn", { hasText: "Film settings" }).click();
  await settings(page)
    .getByRole("navigation")
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .click();
};
const applyChanges = (page: Page) => settings(page).getByRole("button", { name: "Apply changes" }).click();

test.beforeEach(async ({ page }) => {
  await seed();
  const p = await film();
  await writeFilm({
    ...p,
    styles: { dream: { image: "Soft pastel wash.", motion: "Pastel wash." } },
    shots: p.shots.map((s: { id: number }) => (s.id === 3 ? { ...s, style: "dream" } : s)),
  });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("each tier's model shows its price, and a new choice is saved on Apply", async ({ page }) => {
  await open(page, "Models");
  const hero = settings(page).getByLabel("Model for Hero");
  // Prices come from the model list on the server, never typed into the page.
  const prices = (await page.request.get("/api/health").then(r => r.json())).clipModels;
  await expect(hero.locator("option:checked")).toHaveText(
    `${prices.hero.label} · $${prices.hero.perSecond.toFixed(3).replace(/0$/, "")}/s (default)`,
  );
  await expect(settings(page).getByLabel("Model for Acting").locator("option:checked")).toContainText("/s at 720p");
  // Shots that land on a last frame are only offered models that take one.
  const ends = Object.values<{ takesLastFrame: boolean }>(prices).filter(m => m.takesLastFrame).length;
  expect(ends).toBeLessThan(Object.keys(prices).length);
  await expect(settings(page).getByLabel("Model for Standard to last frame").locator("option")).toHaveCount(ends);
  await hero.selectOption("acting");
  await expect(settings(page).getByRole("button", { name: "Models, changed" })).toBeVisible();
  expect((await film()).models || {}).toEqual({});
  await applyChanges(page);
  await expect.poll(async () => (await film()).models).toEqual({ hero: "acting" });
  await open(page, "Models");
  await settings(page).getByLabel("Model for Hero").selectOption("hero"); // back to the default: nothing left to route
  await applyChanges(page);
  await expect.poll(async () => (await film()).models || {}).toEqual({});
});

test("the avoid list is saved on Apply, and cancelling drops it", async ({ page }) => {
  await open(page, "Models");
  await settings(page).getByLabel("Avoid list").fill("flicker, text");
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);
  expect((await film()).negative || "").toBe("");
  await open(page, "Models");
  await settings(page).getByLabel("Avoid list").fill("flicker, text");
  await applyChanges(page);
  await expect.poll(async () => (await film()).negative).toBe("flicker, text");
});

test("a shot style is added, written, renamed and deleted; one a shot uses stays", async ({ page }) => {
  await open(page, "Style");
  const s = settings(page);
  await expect(s.getByRole("button", { name: "Delete dream" })).toBeDisabled();
  await s.getByRole("button", { name: "+ Add style" }).click();
  await s.getByLabel("Image style for style 2").fill("Charcoal on grey paper.");
  await s.getByLabel("Clip style for style 2").fill("Charcoal.");
  const name = s.getByLabel("Style name").nth(1);
  await name.fill("charcoal");
  await name.press("Enter");
  await applyChanges(page);
  await expect
    .poll(async () => (await film()).styles)
    .toEqual({
      dream: { image: "Soft pastel wash.", motion: "Pastel wash." },
      charcoal: { image: "Charcoal on grey paper.", motion: "Charcoal." },
    });
  await open(page, "Style");
  await settings(page).getByRole("button", { name: "Delete charcoal" }).click();
  await applyChanges(page);
  await expect.poll(async () => Object.keys((await film()).styles)).toEqual(["dream"]);
});

test("a page with a change keeps it while you look at other pages", async ({ page }) => {
  await open(page, "Style");
  const s = settings(page);
  await s.getByLabel("Clip style", { exact: true }).fill("Hand-inked.");
  await s.getByRole("button", { name: "Budget" }).click();
  await expect(s.getByRole("button", { name: "Style, changed" })).toBeVisible();
  await s.getByRole("button", { name: /^Style/ }).click();
  await expect(s.getByLabel("Clip style", { exact: true })).toHaveValue("Hand-inked.");
  await applyChanges(page);
  await expect.poll(async () => (await film()).motionStyle).toBe("Hand-inked.");
});

test("Characters has no style words; Animate's missing clip style opens Film settings on Style", async ({ page }) => {
  await writeFilm({ ...(await film()), motionStyle: "" });
  await page.reload();
  await page.locator("#steps button", { hasText: "Characters" }).click();
  const strip = page.getByRole("navigation", { name: "Look, characters and props" });
  await expect(strip.getByRole("button", { name: "Style words" })).toHaveCount(0);
  await page.locator("#steps button", { hasText: "Animate" }).click();
  await page.getByRole("button", { name: "Add one in Film settings" }).click();
  await expect(settings(page).getByRole("button", { name: /^Style/ })).toHaveAttribute("aria-current", "page");
});
