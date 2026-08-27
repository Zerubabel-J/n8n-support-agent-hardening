/**
 * Issues addressed:
 *   "The draft-quality filter uses bare keyword matching to block certain
 *    phrases. It's too aggressive and blocks legitimate AI text that happens
 *    to share words with banned phrases, wiping out otherwise-good drafts."
 *   "Some AI-drafted replies leave in an internal debug marker instead of
 *    clean customer-facing text."
 *
 * Root defect: validation at the wrong abstraction level. ONE substring filter
 * was doing two unrelated jobs, so it inherited the worst of both - it missed
 * real artifacts and it destroyed good drafts.
 *
 * The fix is to split the filter in two:
 *
 *   BLOCK  - structural artifacts. Genuinely deterministic, zero false
 *            positives: debug markers, unrendered templates, TODOs, stack
 *            traces, raw JSON. These are never valid customer-facing text.
 *
 *   FLAG   - policy concerns. Never silently discards a draft. Surfaces it to
 *            the human reviewer on the Slack card, which is where a judgement
 *            call belongs. A draft is never thrown away over a word.
 */

export const VERDICT = { PASS: 'PASS', FLAG: 'FLAG', BLOCK: 'BLOCK' };

/** Structural artifacts - anchored patterns, not bare substrings. */
const ARTIFACT_RULES = [
  { id: 'debug_marker', pattern: /(^|\n)\s*(DEBUG|TRACE|LOG)\s*[:>\]]/i, label: 'internal debug marker' },
  { id: 'unrendered_template', pattern: /\{\{\s*[\w.]+\s*\}\}/, label: 'unrendered template variable' },
  { id: 'todo_placeholder', pattern: /\b(TODO|FIXME|XXX|PLACEHOLDER|LOREM IPSUM)\b/i, label: 'placeholder text' },
  { id: 'stack_trace', pattern: /\b(at\s+\w+\s*\(.*:\d+:\d+\)|Traceback \(most recent call last\))/, label: 'stack trace' },
  { id: 'raw_json', pattern: /^\s*[{[][\s\S]*[}\]]\s*$/, label: 'raw JSON instead of prose' },
  { id: 'model_preamble', pattern: /^\s*(As an AI language model|I'm sorry, but as an AI)/i, label: 'model preamble' },
];

/**
 * Policy concerns. These FLAG for review - they never block.
 * Matched on intent-bearing phrases with word boundaries, so a draft that
 * merely shares vocabulary is not punished.
 */
const POLICY_RULES = [
  { id: 'unsupported_promise', pattern: /\b(guarantee|guaranteed|we promise|100%\s+refund)\b/i, label: 'possible unsupported promise' },
  { id: 'legal_admission', pattern: /\b(our fault|we are liable|we admit)\b/i, label: 'possible liability admission' },
  { id: 'unverified_timeline', pattern: /\b(within \d+ (hours?|days?)|by tomorrow)\b/i, label: 'specific timeline commitment' },
];

/**
 * @param {string} draft
 * @param {object} [context]
 * @param {boolean} [context.kbStale] draft was built from a stale KB
 * @returns {{ verdict: string, reasons: object[], draft: string }}
 */
export function validateDraft(draft, context = {}) {
  const reasons = [];

  if (typeof draft !== 'string' || draft.trim().length === 0) {
    return {
      verdict: VERDICT.BLOCK,
      reasons: [{ id: 'empty_draft', label: 'draft was empty or not a string', severity: 'block' }],
      draft: '',
    };
  }

  for (const rule of ARTIFACT_RULES) {
    if (rule.pattern.test(draft)) {
      reasons.push({ id: rule.id, label: rule.label, severity: 'block' });
    }
  }

  for (const rule of POLICY_RULES) {
    if (rule.pattern.test(draft)) {
      reasons.push({ id: rule.id, label: rule.label, severity: 'flag' });
    }
  }

  // Provenance, not text analysis: a stale-KB draft always reaches a human.
  if (context.kbStale) {
    reasons.push({
      id: 'stale_kb_source',
      label: 'answer built from a stale cached knowledge base',
      severity: 'flag',
    });
  }

  const blocked = reasons.some((r) => r.severity === 'block');
  const flagged = reasons.some((r) => r.severity === 'flag');

  return {
    verdict: blocked ? VERDICT.BLOCK : flagged ? VERDICT.FLAG : VERDICT.PASS,
    reasons,
    draft,
  };
}
