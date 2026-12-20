// The things that must never regress: what you're doing stays put while the app updates around you.
import { expect, test, type Page } from "@playwright/test";
import seed, { emptyShot, film, writeFilm } from "./seed.js";
import { E2E_ROOT } from "./env.js";

const step = (page: Page, name: string) => page.locator("#steps button", { hasText: name }).click();

test.beforeEach(async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("darkroom.project", "test-film"));
  await page.goto("/#/test-film/story");
  await expect(page.locator("#view h1")).toBeVisible();
});

test.afterEach(async ({ page }) => {
  await expect(page.locator("#view")).toBeVisible();
});

test("every step and tab opens", async ({ page }) => {
  const seen: string[] = [];
  page.on("pageerror", e => seen.push(e.message));
  for (const name of ["Story", "Characters", "Locations", "Frames", "Animate", "Edit", "Post"]) {
    await step(page, name);
    await expect(page.locator("#view h1")).toBeVisible();
  }
  await page.locator(".topbar button.brand").click();
  for (const name of ["Films", "Schedule", "Analytics", "Making", "Settings"]) {
    await page.locator("#tabs button", { hasText: name }).click();
    await expect(page.locator("#view h1")).toBeVisible();
  }
  expect(seen).toEqual([]);
});

test("typing in the middle of the script keeps the cursor and saves", async ({ page }) => {
  const box = page.locator(".script-box");
  await box.click();
  await box.evaluate((b: HTMLTextAreaElement) => b.setSelectionRange(5, 5));
  await page.keyboard.type("XYZ");
  await expect(box).toHaveValue("HelloXYZ there, world.");
  expect(await box.evaluate((b: HTMLTextAreaElement) => b.selectionStart)).toBe(8);
  await expect.poll(async () => (await film()).script).toBe("HelloXYZ there, world.");
});

test("typing keeps going through background saves", async ({ page }) => {
  await page.goto("/#/test-film/frames?shot=2");
  const box = page.locator('[data-editor="kf:2"]').getByLabel("Image prompt");
  const text = "the quick brown fox jumps over the lazy dog";
  await box.fill("");
  await box.pressSequentially(text, { delay: 40 });
  await expect(box).toHaveValue(text);
  await expect.poll(async () => (await film()).shots[1].prompt).toBe(text);
});

test("a length box saves when you finish, not as you type", async ({ page }) => {
  await page.goto("/#/test-film/frames?shot=1");
  const box = page.locator('[data-editor="kf:1"] .studio-head').getByLabel("Shot 1 seconds");
  await box.fill("");
  await box.pressSequentially("12");
  await box.blur();
  await expect.poll(async () => (await film()).shots[0].dur).toBe(12);
});

test("a playing clip keeps playing while you edit", async ({ page }) => {
  await step(page, "Animate");
  await page.locator(".tl-pick").first().click();
  const video = page.locator(".stage video");
  await video.evaluate((v: HTMLVideoElement & { mine?: boolean }) => {
    v.mine = true;
    return v.play();
  });
  await page.locator(".maker-clip textarea").pressSequentially(" Again.");
  await expect.poll(async () => (await film()).shots[0].motion).toContain("Again.");
  const after = await video.evaluate((v: HTMLVideoElement & { mine?: boolean }) => [v.mine, v.paused]);
  expect(after).toEqual([true, false]);
});

test("the page stays where it is when a picture is approved", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(1).click();
  const kf2 = page.locator('[data-editor="kf:2"]');
  await kf2.getByRole("button", { name: "✓ Approve" }).scrollIntoViewIfNeeded();
  const where = () =>
    page.evaluate(() => [window.scrollY, document.querySelector(".ws-center")?.scrollTop ?? -1].join());
  const y = await where();
  await kf2.getByRole("button", { name: "✓ Approve" }).click();
  await expect(kf2.getByRole("button", { name: "✓ Approved" })).toBeVisible();
  expect(await where()).toBe(y);
});

test("a frame that builds on an unapproved one waits, then unlocks when it's approved", async ({ page }) => {
  // A fifth shot that builds on shot 2's position; shot 2 isn't approved yet.
  const p = await film();
  await writeFilm({ ...p, shots: [...p.shots, emptyShot(5, { contRef: "shot:2" })] });
  await page.reload();
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(4).click();
  const generate = page.locator('[data-editor="kf:5"] .studio-go');
  // The waiting message moved into its own role="status" paragraph, with a leading "Can't be generated yet.",
  // rather than sharing the generic .studio-why line (unrelated to this feature).
  await expect(page.locator('[data-editor="kf:5"] .studio-waiting')).toContainText("Waiting on shot 2");
  await expect(generate).toBeDisabled();
  await page.locator(".tl-pick").nth(1).click();
  const kf2 = page.locator('[data-editor="kf:2"]');
  await kf2.getByRole("button", { name: "✓ Approve" }).click();
  await expect(kf2.getByRole("button", { name: "✓ Approved" })).toBeVisible();
  await page.locator(".tl-pick").nth(4).click();
  await expect(page.locator('[data-editor="kf:5"] .studio-waiting')).toHaveCount(0);
  await expect(generate).toBeEnabled();
});

test("a frame's continuity picture is chosen from earlier shots and removed", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(2).click();
  const kf3 = page.locator('[data-editor="kf:3"]'),
    // No popup on the chip itself: clicking it opens the picture in the Lightbox, and "Change" there opens
    // the same picker that used to open directly from a control beside the box. The empty chip's own name reads
    // "No continuity picture yet" (frameRefs.ts), not the bare "None" the picker option itself still says.
    pick = kf3.getByRole("button", { name: "View No continuity picture yet" });
  await expect(pick).toBeVisible();
  await pick.click();
  const dialog = page.getByRole("dialog", { name: "No continuity picture yet" });
  await dialog.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("dialog", { name: "Continuity picture" }).getByRole("option")).toHaveText([
    "None",
    "The shot before",
    "Shot 1",
    "Shot 2",
  ]);
  await page.getByRole("option", { name: "Shot 1" }).click();
  await expect.poll(async () => (await film()).shots[2].contRef).toBe("shot:1");
  // The chip's name is inherited straight from the picture itself (shot 1's), not a made-up category word.
  const chip = kf3.locator(".pc-chip", { hasText: "frame 1's picture" });
  await expect(chip).toBeVisible();
  await chip.hover();
  await chip.getByRole("button", { name: /Stop sending/ }).click();
  await expect.poll(async () => (await film()).shots[2].contRef).toBe("none");
  await expect(chip).toHaveCount(0);
  await expect(pick).toBeVisible();
});

test("a frame built on the shot its continuity points at shows that picture once, as its base", async ({ page }) => {
  // The engine sends shot 1's picture once, as the base; it isn't also a separate continuity picture to remove.
  const p = await film();
  await writeFilm({
    ...p,
    shots: p.shots.map((s: { id: number }) => (s.id === 3 ? { ...s, base: "shot:1", contRef: "shot:1" } : s)),
  });
  await page.reload();
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(2).click();
  const kf3 = page.locator('[data-editor="kf:3"]');
  // The Start chip's own name is what it actually is, not the word "Start" - and like any chip with a picture set,
  // it comes off with ✕, back to a new image. It shows once, not as a second, separate continuity chip too.
  const startChip = kf3.locator(".pc-chip", { hasText: "frame 1's picture" });
  await expect(startChip).toHaveCount(1);
  await startChip.hover();
  await startChip.getByRole("button", { name: /Stop sending/ }).click();
  await expect.poll(async () => (await film()).shots[2].base).toBe("new");
});

test("a location's chip on a frame is just named by what it is, with no role to switch", async ({ page }) => {
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(2).click();
  const kf3 = page.locator('[data-editor="kf:3"]');
  // Shot 3 starts at "A room." by default (base "new"): the location chip just names the location, nothing to pick.
  // Its own ✕ is real too (frameRefs.ts): clearing it drops the shot's location entirely, the same state
  // a brand new shot starts in - only a location's own view-strip pictures and the style reference stay locked.
  const locChip = kf3.locator(".pc-chip", { hasText: "Room" });
  await expect(locChip).toBeVisible();
  await expect(locChip.locator(".pc-x")).toHaveCount(1);
  // Picking the location as what this frame starts from (the Start chip's own Lightbox, "Change" opening the same
  // picker that used to open from a separate button beside the box) makes the room's own still the base; the
  // location then shows once, under its own name, not twice. It's now removable too, the same ✕ as any other chip
  // whose picture is actually set - clearing it back to a new image.
  await kf3.getByRole("button", { name: "View A new image" }).click();
  await page.getByRole("dialog", { name: "A new image" }).getByRole("button", { name: "Change" }).click();
  await page.getByRole("option", { name: "The Room still, changed by this prompt" }).click();
  await expect.poll(async () => (await film()).shots[2].base).toBe("loc");
  const startChip = kf3.locator(".pc-chip", { hasText: "Room" });
  await expect(startChip).toHaveCount(1);
  await startChip.hover();
  await startChip.getByRole("button", { name: /Stop sending/ }).click();
  await expect.poll(async () => (await film()).shots[2].base).toBe("new");
});

test("the automatic style reference picture shows under a frame as its own, accurate label", async ({ page }) => {
  const p = await film();
  await writeFilm({ ...p, styleRef: "keyframes/2.png" });
  await page.reload();
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(2).click();
  const kf3 = page.locator('[data-editor="kf:3"]');
  // Shot 3's own frame isn't the style reference, so it is sent and shown, never mistaken for the frame's own base.
  await expect(kf3.locator(".pc-chip", { hasText: "Style reference" })).toBeVisible();
});

test("clicking a plain chip just opens it bigger, with nothing on it but the ✕", async ({ page }) => {
  const p = await film();
  await writeFilm({ ...p, styleRef: "keyframes/2.png" });
  await page.reload();
  await step(page, "Frames");
  await page.locator(".tl-pick").nth(2).click();
  const kf3 = page.locator('[data-editor="kf:3"]');
  await kf3.getByRole("button", { name: "View Style reference" }).click();
  const dialog = page.getByRole("dialog", { name: "Style reference" });
  await expect(dialog.locator("img")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Change" })).toHaveCount(0);
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("a clip is made, reviewed and approved", async ({ page }) => {
  await step(page, "Animate");
  await page.locator(".tl-pick").nth(2).click();
  await page.locator(".maker-clip .btn.primary").click();
  await expect(page.locator(".insp-top .chip")).toHaveText("Making…");
  await expect(page.locator(".insp-top .chip")).toHaveText("To review", { timeout: 15000 });
  await page.getByRole("button", { name: "✓ Approve this take" }).click();
  await expect.poll(async () => (await film()).shots[2].clip.status).toBe("approved");
});

test("a new plan waits for Load", async ({ page }) => {
  const fs = await import("node:fs");
  fs.writeFileSync(
    `${E2E_ROOT}/test-film/plan.json`,
    JSON.stringify({ version: "e2e-v2", shotUpdates: [{ id: 1, vo: "Loaded line." }] }),
  );
  await expect(page.locator(".plan-banner")).toBeVisible({ timeout: 8000 });
  expect((await film()).shots[0].vo).not.toBe("Loaded line.");
  await page.locator(".plan-banner .btn").click();
  await expect(page.locator(".plan-banner")).toBeHidden();
  await expect.poll(async () => (await film()).shots[0].vo).toBe("Loaded line.");
});

// The Load banner is the first thing under the steps row on every step, and pushes the page down rather than covering
// it: the workspaces (Frames, Edit) still fit the window with it showing.
async function offerPlan(page: Page) {
  const fs = await import("node:fs");
  fs.writeFileSync(
    `${E2E_ROOT}/test-film/plan.json`,
    JSON.stringify({ version: "e2e-v3", summary: "one new line", shotUpdates: [{ id: 1, vo: "Loaded line." }] }),
  );
  await expect(page.locator(".plan-banner")).toBeVisible({ timeout: 8000 });
}

async function bannerSitsUnderSteps(page: Page, fits: string | null) {
  const bar = await page.locator("#topbar").boundingBox(),
    banner = await page.locator(".plan-banner").boundingBox(),
    view = await page.locator("#view").boundingBox(),
    width = page.viewportSize()!.width;
  expect(bar && banner && view).toBeTruthy();
  expect(Math.abs(banner!.y - (bar!.y + bar!.height))).toBeLessThanOrEqual(1);
  expect(banner!.x).toBeLessThanOrEqual(1);
  expect(banner!.width).toBeGreaterThanOrEqual(width - 1);
  expect(view!.y).toBeGreaterThanOrEqual(banner!.y + banner!.height - 1);
  if (fits) {
    const box = await page.locator(fits).boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  }
}

test("the plan's Load banner sits right under the steps on every step", async ({ page }) => {
  await offerPlan(page);
  for (const [name, fits] of [
    ["Story", null],
    ["Characters", ".workspace"],
    ["Frames", ".workspace"],
    ["Animate", ".workspace"],
    ["Edit", ".editor"],
    ["Post", null],
  ] as const) {
    await step(page, name);
    await expect(page.locator("#view h1")).toBeVisible();
    if (name === "Edit") await expect(page.locator(".ed-scroll")).toBeVisible(); // the editor once loaded, timeline and all
    await bannerSitsUnderSteps(page, fits);
    if (name === "Frames" || name === "Edit" || name === "Story")
      await page.screenshot({ path: `test-results/load-banner-1440-${name.toLowerCase()}.png` });
  }
  await page.locator(".plan-banner .btn").click();
  await expect(page.locator(".plan-banner")).toBeHidden();
  await expect.poll(async () => (await film()).shots[0].vo).toBe("Loaded line.");
});

test("the Load banner stays readable at phone width and barely moves the page", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await step(page, "Story");
  await page.evaluate(() => {
    const w = window as unknown as { shift: number };
    w.shift = 0;
    new PerformanceObserver(l => {
      for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean }[])
        if (!e.hadRecentInput) w.shift += e.value;
    }).observe({ type: "layout-shift" });
  });
  await offerPlan(page);
  await bannerSitsUnderSteps(page, null);
  const text = page.locator(".plan-banner > span"),
    button = page.locator(".plan-banner .btn");
  await expect(text).toBeVisible();
  await expect(button).toBeInViewport({ ratio: 1 });
  // The banner itself fits the phone: no side-scrolling inside it, nothing past the right edge.
  const fit = await page
    .locator(".plan-banner")
    .evaluate(b => [b.getBoundingClientRect().right, b.scrollWidth - b.clientWidth]);
  expect(fit[0]).toBeLessThanOrEqual(375);
  expect(fit[1]).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => (window as unknown as { shift: number }).shift)).toBeLessThan(0.1);
  await page.screenshot({ path: "test-results/load-banner-375-story.png" });
  for (const name of ["Frames", "Edit"]) {
    await step(page, name);
    if (name === "Edit") await expect(page.locator(".ed-scroll")).toBeVisible();
    await bannerSitsUnderSteps(page, null);
    await page.screenshot({ path: `test-results/load-banner-375-${name.toLowerCase()}.png` });
  }
  await button.click();
  await expect(page.locator(".plan-banner")).toBeHidden();
  await expect.poll(async () => (await film()).shots[0].vo).toBe("Loaded line.");
});

test("a shot is added and dragged in the Walkthrough", async ({ page }) => {
  await page.locator(".topbar .tool-btn", { hasText: "Walkthrough" }).click();
  const over = page.locator(".walk-over");
  await over.locator("#shot-1 + .add-between").click();
  await expect(over.locator(".shot-card")).toHaveCount(5);
  await over.locator("#shot-3 .grip").dragTo(over.locator("#shot-2"), { targetPosition: { x: 40, y: 10 } });
  await over.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await film()).shots.map((s: { id: number }) => s.id).join()).toMatch(/^1,\d+,3,2,4$/);
});

// A sideways trackpad swipe that reaches the end of a strip must not turn into the browser's back or forward.
test("sideways swipes stay on the page", async ({ page }) => {
  const overscrollX = (sel: string) =>
    page
      .locator(sel)
      .first()
      .evaluate(e => getComputedStyle(e).overscrollBehaviorX);
  expect(await overscrollX("html")).toBe("none");
  expect(await overscrollX("#steps")).toBe("none");
  for (const [name, sel] of [
    ["Characters", ".asset-strip .tl-row"],
    ["Frames", ".tl-row"],
    ["Edit", ".ed-scroll"],
  ]) {
    await step(page, name);
    await expect(page.locator(sel).first()).toBeVisible();
    expect(await overscrollX(sel), `${name}: ${sel}`).toBe("none");
  }
});

test("removing the selected shot keeps the strip where it was", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await step(page, "Frames");
  const strip = page.locator(".shot-timeline .tl-row"),
    shots = page.locator(".shot-timeline .tl-shot"),
    current = () => page.locator(".shot-timeline .tl-shot.on").getAttribute("data-key");
  // Enough shots that the strip scrolls; each new one is empty, so removing it asks nothing.
  for (let i = 0; i < 12; i++) await page.locator(".shot-timeline .tl-insert").last().click();
  await expect(shots).toHaveCount(16);
  await expect.poll(() => strip.evaluate(r => r.scrollLeft)).toBeGreaterThan(0);
  // Scroll the strip partway (not to its end, where any removal must pull it back) and pick a shot in view there.
  await strip.evaluate(r => (r.scrollLeft = 500));
  await page.locator(".shot-timeline .tl-pick").nth(6).click();
  const left = await strip.evaluate(r => r.scrollLeft),
    next = await shots.nth(7).getAttribute("data-key");
  expect(left).toBe(500);
  await page.locator(".shot-timeline .tl-x").nth(6).click();
  await expect(shots).toHaveCount(15);
  // The shot that took its place is selected, and the strip hasn't moved.
  await expect.poll(current).toBe(next);
  expect(await strip.evaluate(r => r.scrollLeft)).toBe(left);
  // Removing the last shot selects the one before it.
  await page.locator(".shot-timeline .tl-pick").last().click();
  const before = await shots.nth(13).getAttribute("data-key");
  await page.locator(".shot-timeline .tl-x").last().click();
  await expect(shots).toHaveCount(14);
  await expect.poll(current).toBe(before);
});

// Darkroom opens on Films. A card opens the film in the Studio (no Home sections there); "Darkroom" and browser
// Back both return to Films; the card's ⋯ menu renames the film.
test("Darkroom opens on Films, a card opens the Studio, and Darkroom goes back", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/#\/films$/);
  await expect(page.locator(".films-head h1")).toHaveText("Films");
  await expect(page.locator(".topbar")).toHaveCount(0);
  await page
    .locator(".film-card", { hasText: (await film()).title })
    .locator(".film-thumb")
    .click();
  await expect(page).toHaveURL(/#\/test-film\//);
  await expect(page.locator("#steps")).toBeVisible();
  await expect(page.locator("#tabs")).toHaveCount(0);
  await page.goBack();
  await expect(page.locator(".films-head h1")).toBeVisible();
  await page.goForward();
  await expect(page.locator("#steps")).toBeVisible();
  await page.locator(".topbar button.brand").click();
  await expect(page).toHaveURL(/#\/films$/);
});

test("a film's ⋯ menu renames it", async ({ page }) => {
  await page.goto("/#/films");
  const card = page.locator(".film-card", { hasText: (await film()).title });
  await card.hover();
  await card.getByRole("button", { name: /More for/ }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const box = page.locator(".film-card .ctitle-inp");
  await box.fill("The Long Night");
  await box.press("Enter");
  await expect(page.locator(".film-card .ctitle", { hasText: "The Long Night" })).toBeVisible();
  await expect.poll(async () => (await film()).title).toBe("The Long Night");
  await expect(page).toHaveURL(/#\/films$/);
});

test("Films sorts newest-edited first, and its search bar narrows the list by title", async ({ page }) => {
  await writeFilm({ ...(await film()), updatedAt: "2020-01-01T00:00:00.000Z" }); // older than the film made next
  await page.request.post("/api/projects", { data: { title: "Other film" } });
  await page.goto("/#/films");
  const titles = () => page.locator(".film-card .ctitle").allInnerTexts();
  await expect.poll(titles).toEqual(["Other film", "Test film"]);
  const search = page.getByRole("searchbox", { name: "Search films" });
  await search.fill("other");
  await expect(page.locator(".film-card")).toHaveCount(1);
  await expect(page.locator(".film-card .ctitle")).toHaveText("Other film");
  await search.fill("nothing matches this");
  await expect(page.locator(".film-card")).toHaveCount(0);
  await expect(page.locator(".note")).toHaveText('No film titled "nothing matches this".');
  await search.fill("");
  await expect.poll(titles).toEqual(["Other film", "Test film"]);
});

// Film settings hold changes until "Apply changes", which shows only while something really differs. ✕ cancels.
test("Film settings apply only real changes, and ✕ cancels", async ({ page }) => {
  const settings = () => page.getByRole("dialog", { name: "Film settings" });
  const applyBtn = () => settings().getByRole("button", { name: "Apply changes" });
  const start = await film();
  const other = start.format === "16:9" ? "Vertical 9:16" : "Wide 16:9";
  const back = start.format === "16:9" ? "Wide 16:9" : "Vertical 9:16";
  await page.locator(".topbar .tool-btn", { hasText: "Film settings" }).click();
  await expect(applyBtn()).toHaveCount(0);
  await settings()
    .getByRole("radio", { name: new RegExp(other) })
    .click();
  await expect(applyBtn()).toBeVisible();
  await settings()
    .getByRole("radio", { name: new RegExp(back) })
    .click();
  await expect(applyBtn()).toHaveCount(0);

  await settings().getByRole("navigation").getByRole("button", { name: "Style" }).click();
  const bible = settings().getByLabel("Image style", { exact: true });
  await bible.fill("Ink and watercolor.");
  await expect(applyBtn()).toBeVisible();
  await settings()
    .getByRole("button", { name: /Cancel changes/ })
    .click();
  await expect(settings()).toHaveCount(0);
  expect((await film()).style || "").toBe(start.style || "");

  // It opens again on the page last shown.
  await page.locator(".topbar .tool-btn", { hasText: "Film settings" }).click();
  await expect(settings().getByRole("navigation").getByRole("button", { name: "Style" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await settings().getByLabel("Image style", { exact: true }).fill("Ink and watercolor.");
  await applyBtn().click();
  await expect(settings()).toHaveCount(0);
  await expect.poll(async () => (await film()).style).toBe("Ink and watercolor.");
});

// The bar shows only what's spent and a meter, and isn't clickable; the budget is set in Film settings.
test("the budget is set in Film settings; the bar only shows what's spent", async ({ page }) => {
  const settings = page.getByRole("dialog", { name: "Film settings" });
  await expect(page.locator(".topbar input")).toHaveCount(0);
  await expect(page.locator(".topbar .meter")).toContainText("Spent");
  await page.locator(".topbar .tool-btn", { hasText: "Film settings" }).click();
  await settings.getByRole("navigation").getByRole("button", { name: "Budget" }).click();
  const budget = settings.getByLabel("Budget in dollars");
  await budget.fill("40x");
  await expect(budget).toHaveValue("40");
  await expect(settings.locator(".fs-total")).toContainText("Left after finishing");
  await settings.getByRole("button", { name: "Apply changes" }).click();
  await expect.poll(async () => (await film()).budget).toBe(40);
  await expect(page.locator(".topbar .meter")).toHaveAttribute("title", /\$40\.00 budget/);
});

// A finished step's pill turns light green instead of showing a ✓. Story is finished once there's a shot list.
test("a finished step's pill is green, and Story is finished once there are shots", async ({ page }) => {
  const story = page.locator("#steps button", { hasText: "Story" });
  await expect(story).toHaveClass(/is-done/);
  await expect(page.locator("#steps .st")).toHaveCount(0);
  await writeFilm({ ...(await film()), shots: [] });
  await page.reload();
  await expect(story).not.toHaveClass(/is-done/);
});

test("the film is renamed in Film settings", async ({ page }) => {
  await page.locator(".topbar .tool-btn", { hasText: "Film settings" }).click();
  const settings = page.getByRole("dialog", { name: "Film settings" });
  await settings.getByLabel("Film name").fill("The Long Night");
  await settings.getByRole("button", { name: "Apply changes" }).click();
  await expect.poll(async () => (await film()).title).toBe("The Long Night");
  await expect(page.locator(".topbar .film-name")).toHaveText("The Long Night");
});
