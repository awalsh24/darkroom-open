// Buttons. Primary (blue) is the one main action of a view, at most one per view: Generate, Animate, Export.
// Everything else is secondary (raised grey) or ghost (text only). See DESIGN.md.
import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: "sm" | "md";
  children: ReactNode;
}

const VARIANT: Record<Variant, string> = { primary: "primary", secondary: "", ghost: "ghost" };

export function Button({ variant = "secondary", size = "sm", className = "", children, ...rest }: ButtonProps) {
  const cls = ["btn", size === "sm" ? "sm" : "", VARIANT[variant], className].filter(Boolean).join(" ");
  return (
    <button type="button" className={cls} {...rest}>
      {children}
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string; // read aloud and shown on hover, since the button only has a symbol
  children: ReactNode;
}

export function IconButton({ label, className = "", children, ...rest }: IconButtonProps) {
  return (
    <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}
