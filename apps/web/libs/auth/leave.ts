import { forgetTyped } from '@/app/(app)/setup/brain-form';
import { forgetStartedLogin } from '@/app/(app)/setup/started-login';
import { forgetSupportChat } from '@/libs/support-chat/crisp';
import { takeAskedPage } from '@/libs/setup/after-setup';
import { clearSetupSkip } from '@/libs/setup/setup-skip';

import { authClient } from './client';
import { markEnding, takeDraft } from './signed-out';

/** A logout with no answer in this time failed: the person can press it again. */
const SIGN_OUT_LIMIT_MS = 15_000;

/** What a page says when `signOutHere` throws. */
export const SIGN_OUT_FAILED = 'Madison could not log you out. Try again.';

/** Signs this browser out, and clears what the app keeps in it for the signed-in person. The caller then leaves the page. It throws when no
 * answer says that the session is over: the caller stays, and says so. */
export async function signOutHere(): Promise<void> {
  clearSetupSkip();
  takeAskedPage();
  forgetTyped();
  forgetStartedLogin();
  try {
    // An unsent message is of this person: the next one who logs in here does not find it in the chat.
    takeDraft();
  } catch {
    // No storage in this browser: nothing was kept there.
  }
  markEnding(true);
  try {
    const answer = await authClient.signOut({ fetchOptions: { timeout: SIGN_OUT_LIMIT_MS } });
    // An answer of the server that is an error does not throw: the session is still open then.
    if (answer?.error) throw new Error(`the logout was refused (${answer.error.status})`);
  } catch (error) {
    // The page stays: it goes on as before, and a session that did end opens the login at the next request.
    markEnding(false);
    throw error;
  }
  forgetSupportChat();
}

/** What this browser keeps of the chats of a workspace: folders, pins, and which ones were read (app/(app)/chat/use-*.ts). */
const CHAT_KEYS = 'madison.chat.';

/** After the delete of the workspace: as `signOutHere`, and what this browser kept of its chats goes too. It never throws. */
export async function leaveDeletedWorkspace(): Promise<void> {
  try {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith(CHAT_KEYS)) window.localStorage.removeItem(key);
  } catch {
    // No storage in this browser: nothing was kept there.
  }
  // The delete ended the session on the server. This clears its cookie; without it, the next page finds no session for it.
  await signOutHere().catch(() => {
    // The browser still leaves for the page that says that the workspace is gone.
    markEnding(true);
    forgetSupportChat();
  });
}
