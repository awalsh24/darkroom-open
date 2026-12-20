// Surfaces and form pieces: a panel, a tab row, and the text and choice boxes, all on the shared tokens.
import type { ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

export function Surface({
  children,
  className = "",
  label,
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <section className={`surface ${className}`} aria-label={label}>
      {children}
    </section>
  );
}

interface TabsProps<T extends string> {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
}

export function Tabs<T extends string>({ value, options, onChange, label }: TabsProps<T>) {
  return (
    <div className="tabs2" role="tablist" aria-label={label}>
      {options.map(([k, name]) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={value === k}
          className={value === k ? "on" : ""}
          onClick={() => onChange(k)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function TextArea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`inp ${className}`} {...rest} />;
}

export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={`inp select2 ${className}`} {...rest}>
      {children}
    </select>
  );
}
