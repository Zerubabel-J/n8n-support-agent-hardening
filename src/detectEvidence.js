/**
 * Issue addressed:
 *   "Replies sometimes say 'based on your description' when the customer
 *    actually attached a photo or video, instead of referencing the real
 *    evidence type."
 *
 * Root defect: lossy data contract. The attachment information existed on the
 * inbound email but was dropped before the generation stage, so the model had
 * to GUESS what evidence the customer sent - and it guessed "description".
 *
 * The fix is to stop asking the model to infer this at all. Evidence becomes a
 * structured, explicit field on the item contract, computed deterministically
 * from the email, and the correct opening phrase is chosen by code.
 */

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic'];
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/webm'];
const DOC_TYPES = ['application/pdf', 'text/plain', 'application/msword'];

function classifyAttachment(att) {
  const mime = String(att?.mimeType ?? att?.type ?? '').toLowerCase();
  const name = String(att?.filename ?? att?.name ?? '').toLowerCase();

  if (IMAGE_TYPES.includes(mime) || /\.(jpe?g|png|gif|webp|heic)$/.test(name)) return 'image';
  if (VIDEO_TYPES.includes(mime) || /\.(mp4|mov|avi|webm)$/.test(name)) return 'video';
  if (DOC_TYPES.includes(mime) || /\.(pdf|txt|docx?)$/.test(name)) return 'document';
  return 'other';
}

/**
 * Builds the explicit evidence contract handed to the generation stage.
 * @returns {{ has_attachment: boolean, types: string[], counts: object }}
 */
export function detectEvidence(email) {
  const attachments = Array.isArray(email?.attachments) ? email.attachments : [];
  const counts = { image: 0, video: 0, document: 0, other: 0 };

  for (const att of attachments) {
    counts[classifyAttachment(att)] += 1;
  }

  const types = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([t]) => t);

  return {
    has_attachment: types.length > 0,
    types,
    counts,
  };
}

/**
 * Chooses the opening phrase deterministically. The model never decides this,
 * so it can never say "based on your description" over an attached photo.
 */
export function evidencePhrase(evidence) {
  const { counts } = evidence;
  const parts = [];
  if (counts.image === 1) parts.push('the photo');
  else if (counts.image > 1) parts.push(`the ${counts.image} photos`);
  if (counts.video === 1) parts.push('the video');
  else if (counts.video > 1) parts.push(`the ${counts.video} videos`);
  if (counts.document === 1) parts.push('the document');
  else if (counts.document > 1) parts.push(`the ${counts.document} documents`);

  if (parts.length === 0) return 'From what you have described';

  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

  return `Thanks for sending ${list}`;
}
