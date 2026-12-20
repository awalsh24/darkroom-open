// Reject (December: the reason is typed, not a canned chip). Clicking Reject opens a dialog; the only
// way anything is marked rejected is Submit with a non-empty typed reason - Cancel or Esc leaves it exactly as it
// was. The reject and its reason are then recorded together. In test mode, on a throwaway film.
import { expect, test, type Page } from "@playwright/test";
import seed, { film } from "./seed.js";
import { listOutcomes } from "./store.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();
const rejectDialog = (page: Page) => page.getByRole("dialog", { name: "Why is this rejected?" });

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test("Reject opens a dialog; Submit needs typed text, and both the reject and its reason are recorded", async ({
  page,
}) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  await page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" }).click();
  const dialog = rejectDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Submit" })).toBeDisabled();
  // A quick tag only inserts a word; it never submits by itself.
  await dialog.getByRole("button", { name: "style off" }).click();
  await expect(dialog.getByRole("button", { name: "Submit" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Submit" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await film()).shots[1].frame.rejected).toBe("keyframes/2.png");
  // Rejected gets its own violet dot on the strip, distinct from the yellow "needs review" it was a moment ago.
  await expect(page.locator(".shot-timeline .tl-shot").nth(1).locator(".sdot").first()).toHaveClass(/s-rejected/);
  await expect
    .poll(async () => (await listOutcomes("test-film")).find(o => o.kind === "rejected")?.reason, { timeout: 5000 })
    .toBe("style off");
  // The reason shows at once with a check mark, and the card now offers Generate again instead of Approve.
  await expect(page.locator(`[data-editor="kf:2"] .reject-done`)).toHaveText("✓ Rejected · style off");
  await expect(page.locator(`[data-editor="kf:2"] .stage-tag.is-rejected`)).toHaveText("✕ Rejected");
  await expect(page.locator('[data-editor="kf:2"]').getByRole("button", { name: /^Generate again/ })).toBeVisible();
  await expect(page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✓ Approve" })).toHaveCount(0);
  // It survives a refresh.
  await page.reload();
  await expect(page.locator("#view h1")).toBeVisible();
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  await expect(page.locator(`[data-editor="kf:2"] .reject-done`)).toHaveText("✓ Rejected · style off");
  await expect(page.locator(`[data-editor="kf:2"] .stage-tag.is-rejected`)).toBeVisible();
  // Reconsidering the reason is Undo reject, then Reject again - there's no edit-in-place.
  await page.locator('[data-editor="kf:2"]').getByRole("button", { name: "Undo reject" }).click();
  await expect(page.locator(`[data-editor="kf:2"] .stage-tag.is-rejected`)).toHaveCount(0);
  await expect(page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" })).toBeVisible();
  await expect.poll(async () => (await film()).shots[1].frame.rejected ?? null).toBeNull();
  await expect(page.locator(".shot-timeline .tl-shot").nth(1).locator(".sdot").first()).toHaveClass(/s-review/);
});

test("Cancel and Esc on the dialog reject nothing", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  await page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" }).click();
  let dialog = rejectDialog(page);
  await dialog.getByRole("textbox", { name: "Why it was rejected" }).fill("would have rejected it");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await film()).shots[1].frame.rejected ?? null).toBeNull();

  await page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" }).click();
  dialog = rejectDialog(page);
  await dialog.getByRole("textbox", { name: "Why it was rejected" }).fill("would have rejected it");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await film()).shots[1].frame.rejected ?? null).toBeNull();
});

test("a reject that fails to save shows the error and leaves the picture exactly as it was", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  await page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" }).click();
  const dialog = rejectDialog(page);
  // Reject and its reason are one request now: a failure here can never leave something rejected with no reason.
  await page.route("**/frames/kf/2/action", route => route.fulfill({ status: 500, body: '{"error":"disk full"}' }));
  await dialog.getByRole("textbox", { name: "Why it was rejected" }).fill("style off");
  await dialog.getByRole("button", { name: "Submit" }).click();
  await expect(page.locator("#toast")).toContainText("disk full");
  await expect.poll(async () => (await film()).shots[1].frame.rejected ?? null).toBeNull();
  await expect(page.locator('[data-editor="kf:2"]').getByRole("button", { name: "✕ Reject" })).toBeVisible();
});

test("Reject on a clip opens the same dialog; the tags are words, not saved values by themselves", async ({ page }) => {
  await step(page, "Animate");
  await page.locator(".tl-pick").nth(2).click();
  await page.locator(".maker-clip .btn.primary").click();
  await expect(page.locator(".insp-top .chip")).toHaveText("To review", { timeout: 15000 });
  await page.locator(".studio-verdict").getByRole("button", { name: "✕ Reject" }).click();
  const dialog = rejectDialog(page);
  await dialog.getByRole("button", { name: "motion/physics" }).click();
  await dialog.getByRole("button", { name: "Submit" }).click();
  await expect.poll(async () => (await film()).shots[2].clip.rejected).toBeTruthy();
  // A rejected clip gets the same violet dot a rejected picture does, unmistakable from "needs review" at a glance.
  await expect(page.locator(".shot-timeline .tl-shot").nth(2).locator(".sdot").last()).toHaveClass(/s-rejected/);
  await expect(page.locator(".studio-rejected .reject-done")).toHaveText("✓ Rejected · motion/physics");
  await expect(page.locator(".studio-verdict").getByRole("button", { name: "Generate again" })).toBeVisible();
  await page.reload();
  await expect(page.locator("#view h1")).toBeVisible();
  await step(page, "Animate");
  await page.locator(".tl-pick").nth(2).click();
  await expect(page.locator(".studio-rejected .reject-done")).toHaveText("✓ Rejected · motion/physics");
  await page.locator(".studio-rejected").getByRole("button", { name: "Undo reject" }).click();
  await page.getByRole("button", { name: "✓ Approve this take" }).click(); // approving anyway is fine
  await expect.poll(async () => (await film()).shots[2].clip.status).toBe("approved");
  const kinds = (await listOutcomes("test-film")).map(o => o.kind);
  expect(kinds).toEqual(["rejected", "unrejected", "approved"]);
});
