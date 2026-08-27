import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { processBatch, withRetry, isRetryable, ITEM_STATE } from '../src/processBatch.js';

const noSleep = async () => {};
const rateLimit = () => Object.assign(new Error('rate limit exceeded'), { status: 429 });
const malformed = () => new TypeError("Cannot read properties of undefined (reading 'case_type')");

const items = Array.from({ length: 6 }, (_, i) => ({ id: `email-${i + 1}` }));

describe('Issue: "one malformed record can throw an unhandled error that kills the entire batch run"', () => {
  test('a malformed record skips just that record and the run completes', async () => {
    const run = await processBatch(
      items,
      async (item) => {
        if (item.id === 'email-3') throw malformed();
        return { id: item.id, draft: 'ok' };
      },
      { retry: { attempts: 1, sleepFn: noSleep } }
    );

    assert.equal(run.summary.run_completed, true);
    assert.equal(run.summary.succeeded, 5);
    assert.equal(run.summary.failed, 1);
    assert.equal(run.ledger[0].item_id, 'email-3');
    assert.equal(run.ledger[0].state, ITEM_STATE.FAILED);
  });

  test('every other record in the batch is still drafted', async () => {
    const run = await processBatch(
      items,
      async (item) => {
        if (item.id === 'email-1') throw malformed();
        return { id: item.id, draft: 'ok' };
      },
      { retry: { attempts: 1, sleepFn: noSleep } }
    );
    assert.deepEqual(run.processed.map((p) => p.id), ['email-2', 'email-3', 'email-4', 'email-5', 'email-6']);
  });
});

describe('Issue: "a rate-limit response from the provider can kill the whole batch run"', () => {
  test('429 is classified as retryable', () => {
    assert.equal(isRetryable(rateLimit()), true);
    assert.equal(isRetryable(malformed()), false);
  });

  test('a transient 429 is retried and then succeeds', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => { calls += 1; if (calls < 3) throw rateLimit(); return 'drafted'; },
      { attempts: 3, sleepFn: noSleep }
    );
    assert.equal(result, 'drafted');
    assert.equal(calls, 3);
  });

  test('a persistent 429 gracefully skips just that case, marked RETRY_PENDING', async () => {
    const run = await processBatch(
      items,
      async (item) => { if (item.id === 'email-5') throw rateLimit(); return { id: item.id }; },
      { retry: { attempts: 2, sleepFn: noSleep } }
    );
    assert.equal(run.summary.run_completed, true);
    assert.equal(run.summary.retry_pending, 1);
    assert.equal(run.ledger[0].state, ITEM_STATE.RETRY_PENDING);
  });

  test('a non-retryable error is not retried', async () => {
    let calls = 0;
    await assert.rejects(() =>
      withRetry(async () => { calls += 1; throw malformed(); }, { attempts: 3, sleepFn: noSleep })
    );
    assert.equal(calls, 1);
  });

  test('a malformed record AND a rate limit in the same batch: run still completes', async () => {
    const run = await processBatch(
      items,
      async (item) => {
        if (item.id === 'email-2') throw malformed();
        if (item.id === 'email-5') throw rateLimit();
        return { id: item.id };
      },
      { retry: { attempts: 2, sleepFn: noSleep } }
    );
    assert.equal(run.summary.run_completed, true);
    assert.equal(run.summary.succeeded, 4);
    assert.equal(run.summary.failed, 2);
  });

  test('Retry-After from the provider is honoured', async () => {
    const delays = [];
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        if (calls < 2) throw Object.assign(rateLimit(), { retryAfterMs: 7000 });
        return 'ok';
      },
      { attempts: 3, sleepFn: async (ms) => { delays.push(ms); } }
    );
    assert.deepEqual(delays, [7000]);
  });
});
