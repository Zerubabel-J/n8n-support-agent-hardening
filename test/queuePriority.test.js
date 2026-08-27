import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculatePriority, selectBatch } from '../src/calculatePriority.js';

const emails = JSON.parse(readFileSync(new URL('../fixtures/emails.json', import.meta.url)));
const NOW = '2026-08-27T12:00:00Z';

describe('Issue: "newer or more urgent items can sit stuck behind old ones for multiple run cycles"', () => {
  test('an urgent new item outranks a week-old routine item', () => {
    const urgent = calculatePriority(emails.urgent_email, NOW);
    const old = calculatePriority(emails.old_backlog_item, NOW);
    assert.ok(urgent.priority_score > old.priority_score);
  });

  test('the client\'s exact scenario: 1 urgent item behind a 500-item backlog surfaces first', () => {
    const backlog = Array.from({ length: 500 }, (_, i) => ({
      ...emails.old_backlog_item,
      id: `old-${i}`,
    }));
    const batch = selectBatch([...backlog, emails.urgent_email], { limit: 20, nowIso: NOW });
    assert.equal(batch[0].id, 'email-urgent', 'urgent item must not wait multiple run cycles');
  });

  test('urgency signals are explicit and auditable', () => {
    const p = calculatePriority(emails.urgent_email, NOW);
    assert.ok(p.priority_signals.includes('urgent_language'));
    assert.ok(p.priority_signals.includes('vip_customer'));
  });

  test('age still contributes, so nothing starves forever', () => {
    const older = calculatePriority({ ...emails.old_backlog_item, received_at: '2026-08-01T12:00:00Z' }, NOW);
    const newer = calculatePriority({ ...emails.old_backlog_item, received_at: '2026-08-27T11:00:00Z' }, NOW);
    assert.ok(older.priority_score > newer.priority_score);
  });

  test('age is capped so a large backlog cannot crowd out urgent work', () => {
    const ancient = calculatePriority({ ...emails.old_backlog_item, received_at: '2020-01-01T00:00:00Z' }, NOW);
    const urgent = calculatePriority(emails.urgent_email, NOW);
    assert.ok(urgent.priority_score > ancient.priority_score);
  });

  test('a breached SLA raises priority', () => {
    const base = calculatePriority(emails.normal_email, NOW);
    const breached = calculatePriority({ ...emails.normal_email, sla_deadline: '2026-08-26T00:00:00Z' }, NOW);
    assert.ok(breached.priority_score > base.priority_score);
    assert.ok(breached.priority_signals.includes('sla_breached'));
  });

  test('the batch limit is still respected', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...emails.normal_email, id: `e-${i}` }));
    assert.equal(selectBatch(many, { limit: 20, nowIso: NOW }).length, 20);
  });

  test('ties fall back to oldest-first, preserving current behaviour', () => {
    const a = { ...emails.normal_email, id: 'a', received_at: '2026-08-27T08:00:00Z' };
    const b = { ...emails.normal_email, id: 'b', received_at: '2026-08-27T09:00:00Z' };
    const batch = selectBatch([b, a], { limit: 2, nowIso: NOW });
    assert.equal(batch[0].id, 'a');
  });
});
