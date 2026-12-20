// The one approve/unapprove control, shared by Frames, Locations, Characters (Studio.tsx's Verdict) and Animate
// (animate.tsx's ActionBar): a single toggle, never a separate "Unapprove" link beside a locked badge, so approving
// and unapproving look and read the same everywhere a thing can be approved.
export function ApproveButton({
  approved,
  onToggle,
  disabled,
  approveLabel = "✓ Approve",
}: {
  approved: boolean;
  onToggle: () => void;
  disabled?: boolean;
  approveLabel?: string;
}) {
  return (
    <button
      type="button"
      className={`btn ${approved ? "is-approved" : ""}`}
      onClick={onToggle}
      disabled={disabled}
      title={approved ? "Approved. Click to take the approval back." : ""}
    >
      {approved ? "✓ Approved" : approveLabel}
    </button>
  );
}
