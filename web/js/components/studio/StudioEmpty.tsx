// A studio page with nothing on it yet: an outline of the picture to come, what's missing in a few words, and
// the one thing to do about it. Locations today; Frames when it moves onto the studio.
import type { ReactNode } from "react";

export const PlaceIcon = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
    <rect x="6" y="10" width="36" height="28" rx="3" />
    <path d="M6 32l10-10 8 8 6-6 12 12" strokeLinejoin="round" />
    <circle cx="33" cy="19" r="3" />
  </svg>
);

export function StudioEmpty({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action: { label: string; onClick: () => void };
}) {
  return (
    <section className="studio-empty" aria-labelledby="studio-empty-title">
      <div className="studio-empty-frame">{icon}</div>
      <h2 id="studio-empty-title">{title}</h2>
      <p>{body}</p>
      <button type="button" className="btn primary" onClick={action.onClick}>
        {action.label}
      </button>
    </section>
  );
}
