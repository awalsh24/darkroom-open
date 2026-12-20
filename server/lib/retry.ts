import { errorName } from "./errors.js";
// Retry calls that fail for temporary reasons (rate limits, "high demand", network blips).
export class ProviderError extends Error {
  status: number;
  retryable: boolean;
  provider: string;
  stillRunning: boolean; // the job was sent and may still finish (and bill) on the provider's side
  requestId: string | null; // the provider's own id for the call that failed, when it gave one
  constructor(
    message: string,
    {
      status = 0,
      retryable = false,
      provider = "",
      stillRunning = false,
      requestId = null,
    }: {
      status?: number;
      retryable?: boolean;
      provider?: string;
      stillRunning?: boolean;
      requestId?: string | null;
    } = {},
  ) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.provider = provider;
    this.stillRunning = stillRunning;
    this.requestId = requestId;
  }
}

export const isRetryableStatus = (s: number) =>
  s === 408 || s === 429 || s === 500 || s === 502 || s === 503 || s === 504;

interface RetryOptions {
  tries?: number;
  baseMs?: number;
  onRetry?: (e: unknown, attempt: number, wait: number) => void;
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  { tries = 4, baseMs = 2000, onRetry }: RetryOptions = {},
): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      // A timed-out request may still finish (and bill) on the provider's side, so it is reported, not repeated.
      if (errorName(e) === "TimeoutError" || errorName(e) === "AbortError") {
        last = new ProviderError("The service didn't answer in time. Try again in a minute.", { provider: "network" });
        break;
      }
      last = e;
      const retryable = (e instanceof ProviderError && e.retryable) || errorName(e) === "TypeError"; // fetch network errors are TypeErrors
      if (!retryable || attempt === tries) break;
      const wait = baseMs * 2 ** (attempt - 1) + Math.random() * 500;
      onRetry && onRetry(e, attempt, wait);
      await new Promise(r => setTimeout(r, wait));
    }
  }
  throw last;
}
