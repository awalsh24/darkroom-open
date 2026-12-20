// Every model call is logged complete, so a bad result can be traced to exactly what was sent and what came back.
// The log goes to the database and R2 (store/calls.ts), not to a file per call: logCall only queues it and
// returns, so logging can never slow or break a generation or a film save. Pictures inside are kept once, by hash.
import { enqueueCall } from "../store/calls.js";

interface LogEntry {
  provider?: string;
  model?: string;
  purpose?: string;
  seconds?: number;
  error?: string;
  [key: string]: unknown;
}

export function logCall(projectId: string | null | undefined, entry: LogEntry) {
  try {
    const { provider, model, purpose, seconds, error, ...body } = entry;
    enqueueCall({
      film: projectId || null,
      at: new Date().toISOString(),
      provider: provider || "call",
      model: model || "",
      purpose: String(purpose || ""),
      seconds: typeof seconds === "number" ? seconds : null,
      error: error ? String(error) : null,
      body,
    });
  } catch {
    /* logging must never break a generation */
  }
}
