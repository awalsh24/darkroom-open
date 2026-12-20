// A phone-width window (320-375 px): every step fits the width with no sideways scroll, and the bars keep their controls
// apart (the film's name never sits over the steps, the budget never runs off the edge). Home's sections never vanish.
import { expect, test, type Page } from "@playwright/test";
import seed from "./seed.js";

// Each step, and the part of it that loads last (measured only once it is there, so a late part can't hide).
const STEPS: [string, string][] = [
  ["Story", ".composer"],
  ["Characters", "#view h1"],
  ["Locations", "#view h1"],
  ["Frames", ".studio-meta-extra .shot-sec input"],
  ["Animate", ".shot-timeline"],
  ["Edit", ".ed-tools"],
  ["Post", "#view code"],
];
const WIDTHS = [320, 375];
// Parts that sit inside a column that scrolls or clips (so the page-width check alone can't see them): each of their
// controls must end inside the window too.
const INSIDE: Record<string, string> = {
  Frames: ".studio-meta-extra > *, .shot-story .inp, .studio-head",
};

const outside = (page: Page, sel: string) =>
  page.evaluate(sel => {
    const vw = document.documentElement.clientWidth;
    return [...document.querySelectorAll(sel)]
      .map(el => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width && (r.left < -0.5 || r.right > vw + 0.5))
      .map(
        ({ el, r }) =>
          `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} ${Math.round(r.left)}-${Math.round(r.right)}`,
      );
  }, sel);

type Box = { name: string; x: number; y: number; w: number; h: number };

// The bars' controls that are on screen, as boxes, so overlaps can be named.
const barBoxes = (page: Page) =>
  page.evaluate(() => {
    const parts: [string, string][] = [
      ["home", ".homebar button.brand"],
      ["tabs", ".homebar .tabs"],
      ["film", ".topbar .proj"],
      ["steps", ".topbar .steps"],
      ["meter", ".topbar .meter"],
    ];
    return parts.flatMap(([name, sel]) => {
      const el = document.querySelector(sel);
      if (!el) return [];
      const r = el.getBoundingClientRect();
      return r.width && r.height ? [{ name, x: r.left, y: r.top, w: r.width, h: r.height }] : [];
    });
  });

const overlaps = (boxes: Box[]) =>
  boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter(b => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5)
      .map(b => `${a.name} over ${b.name}`),
  );

// What sticks out past the window's right edge (outside any box that scrolls or clips it), for a readable failure.
const sticksOut = (page: Page) =>
  page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const clipped = (el: Element) => {
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement)
        if (getComputedStyle(a).overflowX !== "visible") return true;
      return false;
    };
    return [...document.querySelectorAll("body *")]
      .filter(el => el.getBoundingClientRect().right > vw + 0.5 && !clipped(el))
      .slice(0, 8)
      .map(
        el =>
          `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} to ${Math.round(el.getBoundingClientRect().right)}`,
      );
  });

// The plan banner ("Claude updated the plan") sits under the film bar on every step; the page fits with or without it.
for (const width of WIDTHS)
  for (const banner of [false, true])
    test(`every step fits a ${width} px window${banner ? " with the plan banner" : ""}`, async ({ page }) => {
      await seed();
      if (banner)
        await page.route("**/plan-status", r =>
          r.fulfill({ json: { ready: "v9", summary: "a longer summary of what the new plan changes in the film" } }),
        );
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
      await page.goto("/#/test-film/story");
      await expect(page.locator("#view h1")).toBeVisible();
      // The page asks for a new plan every 5 seconds, so the banner can take up to one round to show.
      if (banner) await expect(page.locator(".plan-banner")).toBeVisible({ timeout: 12000 });
      for (const [name, last] of STEPS) {
        await page.locator("#steps button", { hasText: name }).click();
        await expect(page.locator("#steps button[aria-current=step]")).toContainText(name);
        await expect(page.locator(last).first()).toBeVisible();
        const { scroll, client } = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
        }));
        expect(scroll, `${name} at ${width}: ${(await sticksOut(page)).join("; ")}`).toBeLessThanOrEqual(client);
        expect(overlaps(await barBoxes(page)), `${name} at ${width}`).toEqual([]);
        if (INSIDE[name]) expect(await outside(page, INSIDE[name]), `${name} at ${width}`).toEqual([]);
      }
    });

// On a narrow window Home's sections used to be hidden outright. Every one stays reachable and inside the window.
for (const width of [320, 375, 768])
  test(`Home's sections show at ${width} px`, async ({ page }) => {
    await seed();
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(page.locator(".films-head h1")).toBeVisible();
    for (const name of ["Films", "Schedule", "Analytics", "Making", "Settings"]) {
      const tab = page.locator("#tabs button", { hasText: name });
      await tab.scrollIntoViewIfNeeded();
      await expect(tab).toBeVisible();
      await expect(tab).toBeInViewport({ ratio: 1 });
    }
    expect(overlaps(await barBoxes(page)), `Home at ${width}`).toEqual([]);
    const { scroll, client } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll).toBeLessThanOrEqual(client);
  });
