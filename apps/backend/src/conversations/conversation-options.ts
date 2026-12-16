// The two limits devices know too live with the other sizes they share
// (src/e2ee/e2ee-sizes.ts, checked against the devices' own constants).
export { MAX_ATTACHMENTS, REQUEST_MESSAGE_LIMIT } from '../e2ee/e2ee-sizes.js';

/** Messages in a page when the request names no number. */
export const MESSAGE_PAGE_DEFAULT = 50;
export const MESSAGE_PAGE_MAX = 100;

/** How long an uploaded file waits for a message to name it: a day. */
export const UNCLAIMED_ATTACHMENT_TTL_MS = 86_400_000;
