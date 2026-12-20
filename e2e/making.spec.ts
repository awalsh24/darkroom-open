// Making: its own tab (needs data collection), with tables from what test mode recorded.
import { expect, test } from "@playwright/test";
import seed from "./seed.js";

test("the Making tab has its own tables", async ({ page }) => {
  await seed();
  const seen: string[] = [];
  page.on("pageerror", e => seen.push(e.message));
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/");
  await page.locator("#tabs button", { hasText: "Making" }).click();
  await expect(page.getByRole("heading", { name: "Approval rate" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Rage clicks" })).toBeVisible();
  await page.getByRole("radio", { name: "All time" }).click();
  await expect(page.getByRole("heading", { name: "Common paths" })).toBeVisible();
  expect(seen).toEqual([]);
});
