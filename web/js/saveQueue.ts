// Saves go out one at a time. At most one save is in flight and at most one waits behind it; the waiting one
// reads the page's state only when it starts, so a burst of typing becomes a single save with the newest text, sent
// after the one before has answered. Two saves in flight could arrive out of order and put back older text.
// hasWaiting(): a save is queued behind the one in flight, so the page holds text the server hasn't seen. An answer
// arriving now must not overwrite that text (store.ts mergeServer).
export interface SaveQueue {
  (): Promise<void>;
  hasWaiting: () => boolean;
}

export function saveQueue(send: () => Promise<void>): SaveQueue {
  let inFlight: Promise<void> | null = null,
    waiting: Promise<void> | null = null;
  const start = (): Promise<void> => {
    const p = send().finally(() => {
      if (inFlight === p) inFlight = null;
    });
    inFlight = p;
    return p;
  };
  const flush = () => {
    if (waiting) return waiting;
    if (!inFlight) return start();
    const p = inFlight
      .catch(() => {}) // the one before failed: still send this one
      .then(() => {
        waiting = null;
        return start();
      });
    waiting = p;
    return p;
  };
  return Object.assign(flush, { hasWaiting: () => waiting !== null });
}
