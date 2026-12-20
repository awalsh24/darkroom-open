// The side panel: an editor that slides over the page so you can make or change a picture without leaving it.
// Closing it (✕ or Esc) leaves you exactly where you were.
import { useEffect } from "react";
import { useStore } from "../react/useFilm.js";
import { IconButton } from "../ui/Button.js";
import { AssetEditor } from "../components/AssetEditor.js";
import { closePanel } from "./actions.js";

export function SidePanel() {
  const { panel } = useStore();
  useEffect(() => {
    if (!panel) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(document.activeElement as HTMLElement)?.closest?.("input,textarea")) closePanel();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [panel]);
  if (!panel) return null;
  return (
    <aside className="side-panel" aria-label="Editor">
      <div className="sp-bar">
        <IconButton label="Close (Esc)" onClick={closePanel}>
          ✕
        </IconButton>
      </div>
      <div className="sp-body">
        <AssetEditor key={`${panel.kind}:${panel.id}`} target={panel} inPanel />
      </div>
    </aside>
  );
}
