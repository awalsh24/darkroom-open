// A page that is one studio over a strip of everything it makes: Characters and Locations, and Frames,
// which also has the References pane on the left. The title is for screen readers (the strip and the meta line say
// where you are); the bulk actions sit at the top right.
import type { ReactNode } from "react";
import { PageLayout } from "../../workspace/Workspace.js";

export function StudioPage({
  title,
  bin,
  strip,
  bulk,
  children,
}: {
  title: string;
  bin?: ReactNode;
  strip: ReactNode;
  bulk?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageLayout bin={bin} strip={strip}>
      <h1 className="sr-only">{title}</h1>
      <div className="studio-page">
        {bulk && <div className="studio-page-bar">{bulk}</div>}
        {children}
      </div>
    </PageLayout>
  );
}
