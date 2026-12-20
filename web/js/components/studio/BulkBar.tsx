// "Generate every empty one" and "Approve every one in review" for a page of pictures: Locations, and
// Characters with its sheets and look pictures. Quiet, at the top right: making one picture is the page's main act.
// Generating asks first, saying what it costs; the button shows how far along the run is.
import type { ReactNode } from "react";
import { money } from "../../util.js";
import { useStore } from "../../react/useFilm.js";
import { Spin } from "../../react/fields.js";
import { askConfirm } from "../../ui/ConfirmDialog.js";
import { Action } from "../../ui/Action.js";
import { batchText } from "../../workspace/status.js";
import { pool, runBatch } from "../frameActions.js";
import { imageRate } from "../picture.js";
import type { StageStatus } from "./VersionStage.js";

export interface BulkItem {
  id: string; // unique across the page: "sheet:main", "loc:kitchen"
  status: StageStatus;
  ready: boolean; // it has what Generate needs (a prompt)
  rejected: boolean;
  free?: boolean; // it copies a picture as it is: made, but costs nothing
  make: () => Promise<unknown>;
  approve: () => unknown;
}

export function BulkBar({
  batchKey,
  noun,
  items,
  isWorking,
  onFill,
  children,
}: {
  batchKey: string; // its run, e.g. "fill:loc"
  noun: [string, string]; // ["picture", "pictures"]
  items: BulkItem[];
  isWorking: (id: string) => boolean;
  onFill?: () => Promise<unknown>; // its own run in place of three at a time (frames: in shot order where one waits)
  children?: ReactNode; // more page actions after these (Frames: Continue)
}) {
  useStore();
  const empty = items.filter(x => x.status === "empty" && x.ready),
    review = items.filter(x => x.status === "review" && !x.rejected),
    paid = empty.filter(x => !x.free).length,
    cost = money(paid * imageRate()),
    running = batchText(batchKey, isWorking),
    word = (n: number) => noun[n === 1 ? 0 : 1];
  const fill = async () => {
    const ok = await askConfirm({
      title: `Generate ${empty.length} ${word(empty.length)}?`,
      body:
        paid < empty.length
          ? `${paid} are drawn from their own prompts, for about ${cost}; ${empty.length - paid} reuse a picture for free.`
          : `Each is drawn from its own prompt, for about ${cost} in all.`,
      confirmLabel: `Generate ${empty.length}`,
    });
    if (!ok) return;
    if (onFill) return onFill();
    const byId = new Map(empty.map(x => [x.id, x]));
    await runBatch(batchKey, empty.length, isWorking, begin =>
      pool([...byId.keys()], id => {
        begin(id);
        return byId.get(id)!.make();
      }),
    );
  };
  if (!running && !empty.length && !review.length && !children) return null;
  return (
    <div className="studio-bulk" role="group" aria-label={`All ${noun[1]}`}>
      {running ? (
        <Action disabled aria-busy="true">
          <Spin /> {running}
        </Action>
      ) : (
        empty.length > 0 && (
          <Action onClick={fill}>
            Generate {empty.length} empty <span className="cost">{cost}</span>
          </Action>
        )
      )}
      {review.length > 0 && (
        <Action onClick={() => Promise.all(review.map(x => x.approve()))}>Approve {review.length} in review</Action>
      )}
      {children}
    </div>
  );
}
