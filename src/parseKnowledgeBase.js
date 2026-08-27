/**
 * Issue addressed:
 *   "The knowledge-base parser silently fails on certain sheet layouts and
 *    falls back to a stale cached copy instead of erroring loudly."
 *
 * Root defect: failure is silent instead of loud. The parser assumed a fixed
 * input shape, so an unexpected sheet layout produced *no error* - it produced
 * a quiet downgrade to yesterday's knowledge.
 *
 * The fix is not "parse harder". It is to make the stale fallback an explicit
 * POLICY DECISION made by the caller, and to make every stale answer carry a
 * marker that survives all the way to the Slack card.
 */

export const KB_POLICY = {
  /** Fail loudly. KB-dependent cases are skipped, not answered from stale data. */
  FAIL_LOUD: 'FAIL_LOUD',
  /** Stale data is permitted, but every draft built from it is flagged. */
  STALE_ALLOWED: 'STALE_ALLOWED',
};

export class KnowledgeBaseError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'KnowledgeBaseError';
    this.details = details;
  }
}

const REQUIRED_COLUMNS = ['case_type', 'approved_answer'];

/**
 * Validates the sheet shape before trusting it. This is the trust boundary
 * that was missing: we assert the layout rather than assuming it.
 */
export function validateSheetShape(rows) {
  const problems = [];

  if (!Array.isArray(rows)) {
    problems.push(`expected an array of rows, received ${typeof rows}`);
    return { valid: false, problems };
  }
  if (rows.length === 0) {
    problems.push('sheet contained zero rows');
    return { valid: false, problems };
  }

  const header = rows[0];
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    problems.push('first row is not a record object');
    return { valid: false, problems };
  }

  const columns = Object.keys(header).map((c) => c.trim().toLowerCase());
  for (const required of REQUIRED_COLUMNS) {
    if (!columns.includes(required)) {
      problems.push(`missing required column "${required}"`);
    }
  }

  return { valid: problems.length === 0, problems };
}

/**
 * @param {object[]} rows        raw rows from the spreadsheet node
 * @param {object}   opts
 * @param {object}   opts.cache  last known-good KB { entries: Map, loadedAt: string }
 * @param {string}   opts.policy KB_POLICY.*
 * @returns {{ entries: Map, stale: boolean, warnings: string[] }}
 */
export function parseKnowledgeBase(rows, { cache = null, policy = KB_POLICY.FAIL_LOUD } = {}) {
  const shape = validateSheetShape(rows);

  if (!shape.valid) {
    // The whole point: we never silently swap in the cache.
    if (policy === KB_POLICY.FAIL_LOUD) {
      throw new KnowledgeBaseError(
        `Knowledge base failed validation and stale fallback is not permitted: ${shape.problems.join('; ')}`,
        { problems: shape.problems }
      );
    }
    if (!cache) {
      throw new KnowledgeBaseError(
        `Knowledge base failed validation and no cached copy exists: ${shape.problems.join('; ')}`,
        { problems: shape.problems }
      );
    }
    // Stale is allowed - but it is now LOUD, not silent.
    return {
      entries: cache.entries,
      stale: true,
      staleSince: cache.loadedAt,
      warnings: [
        `KB validation failed (${shape.problems.join('; ')}). Serving cached copy from ${cache.loadedAt}. Drafts built from this KB are flagged for reviewer attention.`,
      ],
    };
  }

  const entries = new Map();
  const warnings = [];

  for (const [index, row] of rows.entries()) {
    const caseType = String(row.case_type ?? '').trim().toLowerCase();
    const answer = String(row.approved_answer ?? '').trim();

    // Per-row isolation: a bad row is skipped and reported, never fatal.
    if (!caseType || !answer) {
      warnings.push(`row ${index + 1}: skipped (missing case_type or approved_answer)`);
      continue;
    }
    entries.set(caseType, answer);
  }

  if (entries.size === 0) {
    throw new KnowledgeBaseError('Knowledge base parsed but contained zero usable entries', {
      warnings,
    });
  }

  return { entries, stale: false, warnings };
}
