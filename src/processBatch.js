/**
 * Issues addressed:
 *   "One malformed record can throw an unhandled error that kills the entire
 *    batch run, instead of just skipping that one record."
 *   "One of the AI API calls has no retry/error handling wired up, so a
 *    rate-limit response from the provider can kill the whole batch run
 *    instead of gracefully skipping just that case."
 *
 * Root defect: no fault isolation. The run is one atomic unit rather than N
 * independent units, so the blast radius of any single failure is the whole
 * batch.
 *
 * This module is the heart of the fix. Every item is processed inside its own
 * boundary, retryable failures are retried with backoff, and permanent
 * failures are recorded in a ledger. The run ALWAYS completes.
 *
 * In n8n this pairs with per-node "Continue on Fail" plus an Error Trigger
 * workflow - this code is the logic those settings should wrap, not a
 * replacement for configuring them.
 */

export const ITEM_STATE = {
  DRAFTED: 'DRAFTED',
  AWAITING_REVIEW: 'AWAITING_REVIEW',
  SKIPPED: 'SKIPPED',
  RETRY_PENDING: 'RETRY_PENDING',
  FAILED: 'FAILED',
};

/** Errors worth retrying: transient, provider-side, or network. */
export function isRetryable(error) {
  const status = error?.status ?? error?.statusCode;
  if (status === 429 || (status >= 500 && status < 600)) return true;
  const code = String(error?.code ?? '');
  if (['ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) return true;
  return /rate.?limit|timeout|temporarily unavailable/i.test(String(error?.message ?? ''));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Retries with exponential backoff, honouring Retry-After when the provider
 * sends it. This is the error handling that was never wired up.
 */
export async function withRetry(fn, { attempts = 3, baseDelayMs = 500, sleepFn = sleep } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === attempts) break;
      const retryAfter = Number(error?.retryAfterMs ?? 0);
      await sleepFn(retryAfter || baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

/**
 * Processes every item under its own error boundary.
 *
 * @param {object[]} items
 * @param {(item: object) => Promise<object>} handler
 * @returns {{ processed: object[], ledger: object[], summary: object }}
 */
export async function processBatch(items, handler, { retry = {} } = {}) {
  const processed = [];
  const ledger = [];

  for (const item of items) {
    try {
      const result = await withRetry(() => handler(item), retry);
      processed.push({ ...result, state: result.state ?? ITEM_STATE.AWAITING_REVIEW });
    } catch (error) {
      // One item's failure is recorded and the loop continues. Always.
      const retryable = isRetryable(error);
      ledger.push({
        item_id: item?.id ?? null,
        state: retryable ? ITEM_STATE.RETRY_PENDING : ITEM_STATE.FAILED,
        error: String(error?.message ?? error),
        error_type: error?.name ?? 'Error',
        retryable,
      });
    }
  }

  return {
    processed,
    ledger,
    summary: {
      total: items.length,
      succeeded: processed.length,
      failed: ledger.length,
      retry_pending: ledger.filter((l) => l.state === ITEM_STATE.RETRY_PENDING).length,
      run_completed: true,
    },
  };
}
