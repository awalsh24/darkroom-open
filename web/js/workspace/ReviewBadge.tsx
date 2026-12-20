// "N to review" in every bottom strip's header: click it to show only what still needs review on the
// strip you're on; click again to see everything. Hidden at zero, the same rule BulkBar's "Approve N in review"
// already uses — except it stays up while the filter is on, so turning it back off is never a dead end once the
// last item in the filtered view gets approved. The count is the caller's to compute: each strip
// knows what it's actually showing, so the badge no longer guesses at a film-wide total.
import { reviewFilterOn, toggleReviewFilter } from "./review.js";

export function ReviewBadge({ count: n }: { count: number }) {
  const on = reviewFilterOn();
  if (!n && !on) return null;
  return (
    <button
      type="button"
      className={`tl-review ${on ? "is-on" : ""}`}
      onClick={toggleReviewFilter}
      aria-pressed={on}
      title={on ? "Showing only what needs review. Click to show everything." : "Show only what needs review."}
    >
      {n} to review
    </button>
  );
}
