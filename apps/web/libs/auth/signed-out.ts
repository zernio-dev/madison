import { loginAddress } from '@/libs/addresses';

import { SIGNED_OUT } from './sign-in-errors';

const DRAFT_KEY = 'madison-draft';
let leaving = false;
let ending = false;

/**
 * True while this tab ends its own session: a logout, or the delete of the workspace. The session is over on the server before the browser
 * leaves, so another request of the page (the state of the connections is read every few seconds) gets a 401 then. The logout or the
 * delete says where the browser goes, not that request.
 */
export function markEnding(on: boolean): void {
  ending = on;
}

/** Keeps the text of an unsent message in this tab while the person signs in again; only when the tab leaves for that. */
export function keepDraft(text: string): void {
  if (leaving && text.trim()) sessionStorage.setItem(DRAFT_KEY, text);
}

/** The kept text, once. */
export function takeDraft(): string | null {
  const text = sessionStorage.getItem(DRAFT_KEY);
  sessionStorage.removeItem(DRAFT_KEY);
  return text;
}

/**
 * A request from an open tab whose session has ended: the browser goes to the sign-in page, which says why and comes back to this
 * page. The caller still throws, because the page stays on screen until the browser has moved.
 *
 * Not for an answer that another service's status passes through (a decision on an ad change):
 * a 401 there is not about this session.
 */
export function leaveWhenSignedOut(response: Response): void {
  if (response.status !== 401 || ending) return;
  leaving = true;
  const { pathname, search } = window.location;
  window.location.assign(loginAddress({ error: SIGNED_OUT, next: `${pathname}${search}` }));
}
