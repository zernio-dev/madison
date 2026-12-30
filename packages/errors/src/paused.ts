/**
 * What a person of the cloud reads when a safety cap of their workspace stops something. A cap is for a very unusual cost, not
 * for people to manage: the text has no number and names no cap. Staff get the numbers (the admin page). No import:
 * the browser loads this file.
 */

/**
 * `2026-12-22 00:00 UTC`: how a message of the server says a moment, after "at" or "until". The browser turns this form into the
 * person's own time (packages/core/limits/retry-time.ts).
 */
export const momentText = (at: Date): string => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const PAUSED = 'Madison is paused for this workspace';
const NOT_RUN = 'Your message did not run. ';
const SUPPORT = 'Write to zernio.com/support.';

/** `again`: when it starts again; null when staff set the cap to 0, which no moment ends. */
export function pausedText(again: Date | null): string {
  return again
    ? `${PAUSED} because of unusually high use. Our team was told. It starts again at ${momentText(again)}. ${SUPPORT}`
    : `${PAUSED}. ${SUPPORT}`;
}

/** The same for an answer or a job that ran and was cut. */
export const pausedRun = (again: Date | null): string => `Stopped: ${pausedText(again)}`;

/** For Madison herself, who cannot open more web pages: the chat goes on without them. */
export function pausedWeb(again: Date | null): string {
  return again
    ? `Madison cannot open more web pages for this workspace because of unusually high use. Our team was told. It starts again at ${momentText(again)}.`
    : 'Madison cannot open web pages for this workspace.';
}

/** Whether a text of the server says that the workspace is paused, also after it was stored or with a page's words about a review before it. */
export const isPausedText = (text: string): boolean =>
  /^(?:Your message did not run\. |Stopped: |(?:Review|Madison's review) failed: )?Madison is paused for this workspace\b/.test(text);

/** The refusal of a chat message: when the workspace is paused, the person must know that nothing of the message ran. */
export const messageRefusal = (text: string): string => (text.startsWith(PAUSED) ? `${NOT_RUN}${text}` : text);
