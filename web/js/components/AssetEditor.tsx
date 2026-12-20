// The one editor for any picture you make for a film, wherever you are (the side panel, the Locations, Characters and
// Frames pages): the studio (studio/Studio.tsx). A shot's last frame is on it too.
import type { PanelTarget } from "../store.js";
import { StudioFor } from "./studio/StudioFor.js";

export function AssetEditor({ target, inPanel }: { target: PanelTarget; inPanel?: boolean }) {
  return <StudioFor target={target} inPanel={inPanel} />;
}
