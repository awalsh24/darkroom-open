// A clip's resolution on Animate, next to the tier: offered only where the shot's model has more than one, with
// this clip's price at each from the model list, and saved with the film.
import { expect, test, type Page } from "@playwright/test";
import seed, { film, writeFilm } from "./seed.js";

const money = (n: number) => `$${n.toFixed(2)}`;
const resolution = (page: Page) => page.getByRole("radiogroup", { name: "Resolution" });

test.beforeEach(async ({ page }) => {
  await seed();
  const p = await film();
  await writeFilm({ ...p, shots: p.shots.map((s: { id: number }) => (s.id === 3 ? { ...s, tier: "acting" } : s)) });
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
});

test("an Acting clip offers 720p and 1080p with their prices, and his choice is saved", async ({ page }) => {
  const acting = (await page.request.get("/api/health").then(r => r.json())).clipModels.acting;
  await page.goto("/#/test-film/animate?shot=3");
  const group = resolution(page);
  await expect(group.getByRole("radio")).toHaveCount(2);
  // The test film's shots are 3 seconds; prices come from the model list on the server, never typed into the page.
  for (const [res, rate] of Object.entries<number>(acting.resolutions))
    await expect(group.getByRole("radio", { name: new RegExp(res) })).toContainText(money(3 * rate));
  await expect(group.getByRole("radio", { name: /720p/ })).toHaveAttribute("aria-checked", "true");
  await group.getByRole("radio", { name: /1080p/ }).click();
  await expect.poll(async () => (await film()).shots[2].res).toBe("1080p");
  await expect(group.getByRole("radio", { name: /1080p/ })).toHaveAttribute("aria-checked", "true");
  // The Generate button's price follows it, from the server.
  await expect(page.locator(".maker-clip .btn.primary .cost")).toContainText(money(3 * acting.resolutions["1080p"]));
});

test("a clip whose model has one resolution shows no choice", async ({ page }) => {
  await page.goto("/#/test-film/animate?shot=4");
  await expect(page.locator(".maker-clip")).toBeVisible();
  await expect(resolution(page)).toHaveCount(0);
});
