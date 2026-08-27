/**
 * Issue addressed:
 *   "The queue only processes a limited number of oldest items per run, so
 *    during a backlog, newer or more urgent items can sit stuck behind old
 *    ones for multiple run cycles."
 *
 * Root defect: this is not a bug, it is a missing policy. `oldest N` is a
 * perfectly reasonable rule until a backlog exists, at which point it becomes
 * head-of-line blocking.
 *
 * The fix is a priority SCORE rather than a sort key, so urgency, SLA age and
 * customer tier compose instead of competing. Age still contributes - old
 * items rise steadily and cannot starve.
 *
 * NOTE: the weights below are a starting proposal, not a recommendation.
 * "What makes an email urgent" is a business question I would confirm before
 * committing these numbers.
 */

export const WEIGHTS = {
  urgentKeyword: 40,
  vipCustomer: 25,
  slaBreach: 30,
  ageHour: 1.5,
  ageCap: 45,
  firstContact: 10,
  replyThread: -5,
};

const URGENT_PATTERNS = [
  /\burgent\b/i, /\bemergency\b/i, /\basap\b/i, /\bimmediately\b/i,
  /\bcannot (use|access)\b/i, /\bnot working\b/i, /\bbroken\b/i,
  /\blegal\b/i, /\bchargeback\b/i, /\bcancel my\b/i,
];

/**
 * @param {object} item
 * @param {string} nowIso  injected clock - keeps scoring deterministic & testable
 */
export function calculatePriority(item, nowIso) {
  const now = new Date(nowIso).getTime();
  const received = new Date(item.received_at).getTime();
  const ageHours = Math.max(0, (now - received) / 3_600_000);

  const signals = [];
  let score = 0;

  const text = `${item.subject ?? ''} ${item.body ?? ''}`;
  if (URGENT_PATTERNS.some((p) => p.test(text))) {
    score += WEIGHTS.urgentKeyword;
    signals.push('urgent_language');
  }
  if (item.customer_tier === 'vip') {
    score += WEIGHTS.vipCustomer;
    signals.push('vip_customer');
  }
  if (item.sla_deadline && new Date(item.sla_deadline).getTime() < now) {
    score += WEIGHTS.slaBreach;
    signals.push('sla_breached');
  }
  if (item.is_first_contact) {
    score += WEIGHTS.firstContact;
    signals.push('first_contact');
  }
  if (item.is_reply_in_thread) {
    score += WEIGHTS.replyThread;
    signals.push('ongoing_thread');
  }

  // Age contributes but is capped, so a large backlog cannot crowd out
  // everything else - and nothing starves forever.
  const ageScore = Math.min(ageHours * WEIGHTS.ageHour, WEIGHTS.ageCap);
  score += ageScore;
  if (ageScore > 0) signals.push(`age_${ageHours.toFixed(1)}h`);

  return { ...item, priority_score: Number(score.toFixed(2)), priority_signals: signals };
}

/** Ranks and takes the top N. Replaces `SELECT oldest 20`. */
export function selectBatch(items, { limit = 20, nowIso }) {
  return items
    .map((i) => calculatePriority(i, nowIso))
    .sort((a, b) => b.priority_score - a.priority_score ||
                    new Date(a.received_at) - new Date(b.received_at))
    .slice(0, limit);
}
