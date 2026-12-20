// A deleted shot's last picture, kept for RECENTLY_DELETED_DAYS (server/services/projects.ts) so it can come back.
// Nothing shows here once the server has aged the entry out, or once nothing's been deleted yet.
import { useState } from "react";
import { P, act, projectPost, assetUrl } from "../store.js";
import { selectShot } from "../navigate.js";
import { Thumbnail } from "../ui/Media.js";

function timeAgo(iso: string): string {
  const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

async function restore(id: string | number) {
  await act(`restore:${id}`, () => projectPost(`/shots/${encodeURIComponent(id)}/restore`));
  selectShot(id);
}

export function RecentlyDeleted() {
  const [open, setOpen] = useState(false);
  const entries = P().recentlyDeleted || [];
  if (!entries.length) return null;
  return (
    <>
      <button type="button" className="btn sm ghost rd-open" onClick={() => setOpen(true)}>
        Recently Deleted ({entries.length})
      </button>
      {open && (
        <div className="dr-confirm-scrim" onClick={() => setOpen(false)}>
          <div
            className="dr-confirm rd-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Recently Deleted"
            onClick={e => e.stopPropagation()}
          >
            <h2>Recently Deleted</h2>
            <p className="note">Kept for 6 days, then gone for good.</p>
            <ul className="rd-list">
              {[...entries].reverse().map(({ shot, deletedAt }) => (
                <li key={shot.id} className="rd-item">
                  <Thumbnail src={shot.frame.file ? assetUrl(shot.frame.file) : null} label="" className="rd-thumb" />
                  <span className="rd-label">
                    {shot.label || "Shot"}
                    <small>{timeAgo(deletedAt)}</small>
                  </span>
                  <button type="button" className="btn sm" onClick={() => restore(shot.id).then(() => setOpen(false))}>
                    Restore
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}
