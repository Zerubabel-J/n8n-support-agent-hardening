import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseKnowledgeBase, KB_POLICY, KnowledgeBaseError } from '../src/parseKnowledgeBase.js';

const load = (f) => JSON.parse(readFileSync(new URL(`../fixtures/${f}.json`, import.meta.url)));
const malformed = load('malformed_kb');
const valid = load('valid_kb');

const cache = {
  entries: new Map([['refund_request', 'STALE: we can process that refund.']]),
  loadedAt: '2026-08-20T00:00:00Z',
};

describe('Issue: "parser silently fails on certain sheet layouts and falls back to a stale cached copy"', () => {
  test('the sheet layout that used to fail silently now throws loudly', () => {
    assert.throws(
      () => parseKnowledgeBase(malformed.rows, { cache, policy: KB_POLICY.FAIL_LOUD }),
      KnowledgeBaseError
    );
  });

  test('under FAIL_LOUD it refuses to serve the stale cache', () => {
    assert.throws(
      () => parseKnowledgeBase(malformed.rows, { cache, policy: KB_POLICY.FAIL_LOUD }),
      /stale fallback is not permitted/
    );
  });

  test('under STALE_ALLOWED the cache is served but explicitly marked stale', () => {
    const kb = parseKnowledgeBase(malformed.rows, { cache, policy: KB_POLICY.STALE_ALLOWED });
    assert.equal(kb.stale, true);
    assert.equal(kb.staleSince, '2026-08-20T00:00:00Z');
    assert.match(kb.warnings[0], /Serving cached copy/);
  });

  test('stale fallback with no cache available still fails loudly', () => {
    assert.throws(
      () => parseKnowledgeBase(malformed.rows, { cache: null, policy: KB_POLICY.STALE_ALLOWED }),
      /no cached copy exists/
    );
  });

  test('a valid sheet parses and is not marked stale', () => {
    const kb = parseKnowledgeBase(valid.rows, { cache });
    assert.equal(kb.stale, false);
    assert.equal(kb.entries.get('refund_request'), 'We have approved your refund and it will appear in 3-5 business days.');
  });

  test('one malformed row is skipped and reported, not fatal', () => {
    const kb = parseKnowledgeBase(valid.rows, { cache });
    assert.equal(kb.entries.size, 3);
    assert.match(kb.warnings[0], /row 3: skipped/);
  });

  test('non-array input is rejected rather than assumed', () => {
    assert.throws(() => parseKnowledgeBase({ not: 'an array' }, { cache }), KnowledgeBaseError);
  });
});
