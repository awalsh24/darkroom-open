// What the user sees once a picture or clip is rejected: the reason dialog itself lives in
// ui/RejectDialog.tsx - rejectWithReason opens it, then calls onReject, which rejects and saves the reason as one
// request. The reason shows after a refresh ("Rejected · <what was typed>"); Undo reject takes the mark off.
// Reconsidering the reason once it's rejected is Undo reject, then Reject again - there's no separate edit-in-place.
import { rejectWithReason } from "../ui/RejectDialog.js";
import { Action } from "../ui/Action.js";
import type { RejectReasonSaved } from "../../../shared/types.js";

export interface RejectProps {
  rejected: boolean; // this very picture or clip was rejected
  saved?: RejectReasonSaved | null; // the reason saved with it
  onReject: (reason: string) => Promise<unknown>;
  onUnreject: () => void;
  onGenerateAgain: () => void;
}

// "Rejected · wrong camera".
export function rejectedText(saved?: RejectReasonSaved | null) {
  return saved?.reason ? `Rejected · ${saved.reason}` : "Rejected";
}

// The label over a rejected picture or clip, so it doesn't rely on the dimming alone.
export function RejectedTag({ saved }: { saved?: RejectReasonSaved | null }) {
  return <span className="rejected-tag">✕ {rejectedText(saved)}</span>;
}

export function RejectBar({ rejected, saved, onReject, onUnreject }: Omit<RejectProps, "onGenerateAgain">) {
  if (!rejected)
    return (
      <button className="btn sm ghost reject-btn" onClick={() => rejectWithReason(onReject)}>
        ✕ Reject
      </button>
    );
  return (
    <span className="reject-chips" role="group" aria-label="Rejected">
      <span className="reject-done" role="status">
        <span aria-hidden="true">✓ </span>
        {rejectedText(saved)}
      </span>
      <Action onClick={onUnreject}>Undo reject</Action>
    </span>
  );
}
