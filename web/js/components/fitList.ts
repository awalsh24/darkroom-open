// The Animate clip list (and any .shotlist) ends exactly at the bottom of the window and scrolls on its own:
// it used to be "100vh minus a fixed amount" while starting lower down the page, so its last clips sat below the screen
// until the whole page scrolled. Its height is now the visible space below its top edge, kept up to date.
// The height lives in a CSS variable on the page, not on the list itself: clicking a clip redraws the list, and a fresh
// list must already have its fitted height when its scroll position is put back, or a clip near the bottom gets clamped
// and the list jumps.
const PAGE_FOOT = 72; // the space under the list at the very bottom of the page, so it stays pinned there
const fit = () => {
  const l = document.querySelector(".shotlist");
  if (!l) return;
  // The list pins just under the sticky bars, so it never needs to grow past that.
  const bar = document.querySelector(".topbar"),
    stuck = (bar ? bar.getBoundingClientRect().bottom : 0) + 8;
  document.documentElement.style.setProperty("--shotlist-top", `${stuck}px`);
  const top = Math.max(stuck, l.getBoundingClientRect().top);
  // Its height changes as the page scrolls, so its column holds the tallest it can be and the page height stays put.
  const room = Math.max(200, window.innerHeight - stuck - PAGE_FOOT);
  document.documentElement.style.setProperty(
    "--shotlist-max",
    `${Math.min(room, Math.max(200, window.innerHeight - top - 16))}px`,
  );
  document.documentElement.style.setProperty("--shotlist-room", `${room}px`);
};
export function bindFitList(onRender: (fn: () => void) => void) {
  window.addEventListener("resize", fit);
  window.addEventListener("scroll", fit, { passive: true });
  onRender(() => requestAnimationFrame(fit));
  fit();
}
