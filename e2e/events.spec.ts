// Product events: the page reports steps, shots, button labels and generations, and never what
// he types. Test mode, throwaway film.
import { expect, test, type Page } from "@playwright/test";
import seed from "./seed.js";
import { listEvents } from "./store.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();
// Other specs leave events on the same film: only what this test's own page sent counts.
let before = 0;
const seen = async () => (await listEvents("test-film")).filter(e => Number(e.id) > before);
const SENT = { timeout: 15000 }; // the page sends a batch every 5 seconds

test.beforeEach(async ({ page }) => {
  await seed();
  before = Math.max(0, ...(await listEvents("test-film")).map(e => Number(e.id)));
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("steps, shots and button labels are reported with their context", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  await page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" }).click();
  await expect
    .poll(async () => (await seen()).some(e => e.name === "button_clicked" && /Reject/.test(e.label)), SENT)
    .toBe(true);
  const rows = await seen();
  expect(rows.filter(e => e.name === "step_viewed").map(e => e.step)).toContain("frames");
  expect(rows.some(e => e.name === "step_left" && typeof e.data?.seconds === "number")).toBe(true);
  const click = rows.find(e => e.name === "button_clicked" && /Reject/.test(e.label))!;
  expect(click.step).toBe("frames");
  expect(click.shot).toBeTruthy();
  expect(click.mock).toBe(true);
  expect(new Set(rows.map(e => e.session)).size).toBe(1);
});

test("a generation is reported as started and finished, and typed text is never sent", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  await page.locator("textarea").first().fill("zzqx-secret-typed-words");
  // Shot 2 already has a picture, so the button reads "Regenerate with the new prompt" (model.ts generateWording);
  // .studio-go is the stable selector other specs use for the one generate/regenerate button.
  await page.locator('[data-editor="kf:2"] .studio-go').click();
  await expect
    .poll(async () => (await seen()).filter(e => e.name.startsWith("generation_")).map(e => e.name), SENT)
    .toEqual(["generation_started", "generation_finished"]);
  const fin = (await seen()).find(e => e.name === "generation_finished")!;
  expect(fin.kind).toBe("kf");
  expect(fin.data.ok).toBe(true);
  expect(JSON.stringify(await seen())).not.toContain("zzqx-secret-typed-words");
});

test("leaving the page sends what is waiting", async ({ page }) => {
  await step(page, "Animate");
  await page.goto("about:blank");
  await expect.poll(async () => (await seen()).some(e => e.step === "animate"), SENT).toBe(true);
});
