// The one layout every making page shares (Locations, Characters, Frames, Animate): what you're working on fills the
// middle, the things you pick from run along the bottom, and the side panel opens over the right. Frames and Animate
// also have the References pane on the left (collapsed until opened).
import type { ReactNode } from "react";
import { SidePanel } from "./SidePanel.js";
import { RefPane } from "./RefPane.js";
import { ShotTimeline } from "./ShotTimeline.js";
import { BackBanner } from "./BackBanner.js";
import { useStore } from "../react/useFilm.js";
import type { Shot } from "../../../shared/types.js";

export function PageLayout({ bin, strip, children }: { bin?: ReactNode; strip: ReactNode; children: ReactNode }) {
  const { panel } = useStore();
  return (
    <div className={`workspace ${bin ? "" : "no-bin"} ${panel ? "panel-open" : ""}`}>
      {bin}
      <div className="ws-center">
        <BackBanner />
        {children}
      </div>
      <SidePanel />
      {strip}
    </div>
  );
}

// Animate: the References pane, and the shots along the bottom. Its strip reviews each shot's clip, not its
// frame chain (that's Frames' own ShotTimeline, below) — the two pages count and filter separately.
export function Workspace({ shot, children }: { shot: Shot | null; children: ReactNode }) {
  return (
    <PageLayout bin={<RefPane shot={shot} />} strip={<ShotTimeline current={shot} scope="clip" />}>
      {children}
    </PageLayout>
  );
}
