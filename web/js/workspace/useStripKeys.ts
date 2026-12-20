// ← and → step through the strip along the bottom (shots on Frames and Animate, items on Locations and Characters),
// so going through them doesn't take a click each. Never while typing, renaming, or using a video's own controls.
import { useEffect, useRef } from "react";

function typingOrPlaying() {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (/^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(a.tagName) || a.isContentEditable);
}

export function useStripKeys(keys: string[], selected: string | null, onPick: (key: string) => void) {
  const now = useRef({ keys, selected, onPick });
  now.current = { keys, selected, onPick };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented || typingOrPlaying()) return;
      if (document.querySelector("[data-modal]")) return; // something is open over the page
      const { keys: list, selected: cur, onPick: pick } = now.current;
      if (!list.length) return;
      const i = cur == null ? -1 : list.indexOf(cur),
        next = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))];
      e.preventDefault(); // the arrow would otherwise scroll the page sideways
      if (next !== cur) pick(next);
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
}
