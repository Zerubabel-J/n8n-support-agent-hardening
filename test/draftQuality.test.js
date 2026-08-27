import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateDraft, VERDICT } from '../src/validateDraft.js';
import { detectEvidence, evidencePhrase } from '../src/detectEvidence.js';

const load = (f) => JSON.parse(readFileSync(new URL(`../fixtures/${f}.json`, import.meta.url)));
const drafts = load('drafts');
const emails = load('emails');

describe('Issue: "filter is too aggressive and blocks legitimate AI text, wiping out otherwise-good drafts"', () => {
  test('a legitimate draft containing "based on your description" is NOT blocked', () => {
    // This is the exact false positive in the brief: the draft correctly
    // references the photo AND uses the banned phrase. It must survive.
    const r = validateDraft(drafts.legitimate_sharing_banned_words);
    assert.equal(r.verdict, VERDICT.PASS);
    assert.deepEqual(r.reasons, []);
  });

  test('a clean draft passes', () => {
    assert.equal(validateDraft(drafts.clean_draft).verdict, VERDICT.PASS);
  });

  test('a policy concern is FLAGGED for the reviewer, never silently discarded', () => {
    const r = validateDraft(drafts.unsupported_promise);
    assert.equal(r.verdict, VERDICT.FLAG);
    assert.equal(r.reasons[0].id, 'unsupported_promise');
    assert.equal(r.draft, drafts.unsupported_promise, 'the draft text survives for the human to edit');
  });

  test('a stale-KB draft is flagged on provenance, not on its text', () => {
    const r = validateDraft(drafts.clean_draft, { kbStale: true });
    assert.equal(r.verdict, VERDICT.FLAG);
    assert.equal(r.reasons[0].id, 'stale_kb_source');
  });
});

describe('Issue: "some AI-drafted replies leave in an internal debug marker instead of clean customer-facing text"', () => {
  test('an internal debug marker is blocked', () => {
    const r = validateDraft(drafts.debug_marker);
    assert.equal(r.verdict, VERDICT.BLOCK);
    assert.equal(r.reasons[0].id, 'debug_marker');
  });

  test('an unrendered template variable is blocked', () => {
    assert.equal(validateDraft(drafts.unrendered_template).reasons[0].id, 'unrendered_template');
  });

  test('placeholder text is blocked', () => {
    assert.equal(validateDraft(drafts.todo_placeholder).reasons[0].id, 'todo_placeholder');
  });

  test('raw JSON instead of prose is blocked', () => {
    assert.equal(validateDraft(drafts.raw_json).reasons[0].id, 'raw_json');
  });

  test('an empty draft is blocked rather than posted to Slack', () => {
    assert.equal(validateDraft('').verdict, VERDICT.BLOCK);
    assert.equal(validateDraft(null).verdict, VERDICT.BLOCK);
  });

  test('the word "debug" in ordinary prose is not blocked', () => {
    const r = validateDraft('Our engineers will debug the issue and follow up with you shortly.');
    assert.equal(r.verdict, VERDICT.PASS);
  });
});

describe('Issue: "replies say \'based on your description\' when the customer attached a photo or video"', () => {
  test('no attachment yields description-based phrasing', () => {
    const e = detectEvidence(emails.normal_email);
    assert.equal(e.has_attachment, false);
    assert.equal(evidencePhrase(e), 'From what you have described');
  });

  test('a photo is referenced as a photo', () => {
    const e = detectEvidence(emails.image_attachment);
    assert.deepEqual(e.types, ['image']);
    assert.equal(evidencePhrase(e), 'Thanks for sending the photo');
  });

  test('a video is referenced as a video', () => {
    const e = detectEvidence(emails.video_attachment);
    assert.deepEqual(e.types, ['video']);
    assert.equal(evidencePhrase(e), 'Thanks for sending the video');
  });

  test('mixed evidence is described accurately', () => {
    const e = detectEvidence(emails.mixed_attachments);
    assert.equal(evidencePhrase(e), 'Thanks for sending the 2 photos and the video');
  });

  test('evidence is detected from filename when the MIME type is missing', () => {
    const e = detectEvidence({ attachments: [{ filename: 'IMG_0042.HEIC' }] });
    assert.deepEqual(e.types, ['image']);
  });

  test('missing attachment metadata does not throw', () => {
    assert.equal(detectEvidence({}).has_attachment, false);
    assert.equal(detectEvidence(null).has_attachment, false);
  });
});
