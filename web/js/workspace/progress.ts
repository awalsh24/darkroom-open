// A "do them all" run (Fill N empty on Frames and Locations, Generate N remaining clips on Animate): which of its jobs
// have started, so its button can say "Starting 3 of 12…" at once and then "Making 12…" while the jobs run.
// Pure: the page keeps the run in its state and asks here what the button says.

export interface Batch {
  total: number; // jobs this run means to start
  started: string[]; // ids whose job has begun, in order
  launched: boolean; // every job that will start has started (some may be skipped, e.g. still waiting on a frame)
}

export const newBatch = (total: number): Batch => ({ total, started: [], launched: total === 0 });

export function beginJob(b: Batch, id: string | number): Batch {
  const started = [...b.started, String(id)];
  return { ...b, started, launched: b.launched || started.length >= b.total };
}

export const allLaunched = (b: Batch): Batch => ({ ...b, launched: true });

// What the button says while the run is going, or null once it's over (nothing left starting or working).
export function batchLabel(b: Batch | null | undefined, isWorking: (id: string) => boolean): string | null {
  if (!b) return null;
  if (!b.launched) return `Starting ${Math.min(Math.max(b.started.length, 1), b.total)} of ${b.total}…`;
  const n = b.started.filter(isWorking).length;
  return n ? `Making ${n}…` : null;
}
