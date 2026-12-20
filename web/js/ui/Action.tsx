// The overhaul's buttons, replacing the old .btn and underlined .linkbtn as pages are redone. Two tones:
// quiet (text only, a soft grey box on hover) for the small actions beside something, and raised (a grey surface with a
// hairline edge) for the one thing you'd do next. The blue primary stays the old Button's for now: one per view.
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ActionTone = "quiet" | "raised";

interface ActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ActionTone;
  icon?: ReactNode;
  children: ReactNode;
}

export function Action({ tone = "quiet", icon, className = "", children, ...rest }: ActionProps) {
  return (
    <button type="button" className={`dr-action is-${tone} ${className}`} {...rest}>
      {icon && <span className="dr-action-icon">{icon}</span>}
      {children}
    </button>
  );
}

export const PlusIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
    <path d="M8 3.5v9M3.5 8h9" strokeLinecap="round" />
  </svg>
);
