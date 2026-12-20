// Form pieces shared by the React pages.
import { useState, type ReactNode } from "react";
import { render, state } from "../store.js";
import { useStore } from "./useFilm.js";

// A number box that saves when you finish (Enter or leaving it), so clearing it to type a new value doesn't snap to the
// minimum on the way.
export function NumberField({
  value,
  onCommit,
  plain,
  ...props
}: { value: number; onCommit: (value: string) => void; plain?: boolean } & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "onBlur" | "onKeyDown"
>) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    if (draft !== null && draft !== String(value)) onCommit(draft);
    setDraft(null);
  };
  return (
    <input
      {...props}
      className={plain ? undefined : props.className || "inp"}
      type="number"
      value={draft ?? value}
      onChange={e => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={e => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

// A <details> that remembers being open across pages and redraws.
export function Panel({
  id,
  className,
  summary,
  children,
  open,
  onToggle,
}: {
  id: string;
  className?: string;
  summary: ReactNode;
  children: ReactNode;
  open?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const { openPanels } = useStore();
  return (
    <details
      className={className}
      open={open ?? openPanels.has(id)}
      onToggle={e => {
        const now = e.currentTarget.open;
        if (now === openPanels.has(id)) return;
        if (now) openPanels.add(id);
        else openPanels.delete(id);
        onToggle?.(now);
        render();
      }}
    >
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

// A yes/no asked inline before anything that costs money or can't be undone.
export function Confirm({ text, yes, onYes }: { text: ReactNode; yes: string; onYes: () => void }) {
  return (
    <div className="confirm" role="alert">
      <span>{text}</span>
      <button className="btn primary sm" onClick={onYes}>
        {yes}
      </button>
      <button
        className="btn sm"
        onClick={() => {
          state.confirm = null;
          render();
        }}
      >
        Cancel
      </button>
    </div>
  );
}

export const Spin = () => <span className="spin"></span>;

// A hidden file input; the label pointing at it is the visible control.
export function FileInput({
  id,
  accept,
  onFile,
  disabled,
}: {
  id: string;
  accept: string;
  onFile: (file: File | undefined) => void;
  disabled?: boolean;
}) {
  return (
    <input
      type="file"
      id={id}
      accept={accept}
      disabled={disabled}
      hidden
      onChange={e => {
        const f = e.target.files?.[0];
        e.target.value = "";
        onFile(f);
      }}
    />
  );
}
