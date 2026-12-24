import type { SetupAnswer } from '@madison/core/madison';
import type { CloudKeys, CloudKeyState } from '@madison/core/madison/setup/cloud-keys-contract';

import { type StateText, ZERNIO_CHECKING, zernioText } from '../setup/connection-text';

/** What Madison knows of a stored key. Never that it works: nobody checks a key after it is saved. */
export const KEY_TEXT: Record<CloudKeyState['state'], StateText> = {
  set: { label: 'Key saved', variant: 'success', help: null },
  none: { label: 'No key', variant: 'warning', help: null },
  unreadable: { label: 'Key not readable', variant: 'warning', help: 'Madison cannot open the saved key. Paste it again.' },
};

/** A state that a person must do something about. One that nobody knows now is not one to fix: Check again is for that. */
export const needsFix = ({ variant }: StateText) => variant === 'warning' || variant === 'danger';

/** Whether the workspace works with its Zernio API key: it has one, and no Zernio login. */
export const usesZernioKey = ({ keys, zernioLogin }: CloudKeys): boolean =>
  !zernioLogin || (zernioLogin.state === 'none' && keys.zernio.state !== 'none');

/**
 * The state of a workspace's Zernio, the same words wherever Settings shows it. The login or the key says what there is, and `setup`
 * (missing while it is not read, so `reading` or failed) what Zernio answers now.
 */
export function cloudZernioText(keys: CloudKeys, setup: SetupAnswer | undefined, reading = false): StateText {
  const login = keys.zernioLogin;
  const live = (withLogin: boolean) => {
    if (!setup) return null;
    // The first look did not wait for Zernio, and the full one is on its way.
    if (setup.zernio === 'unknown' && setup.ads.some(({ checking }) => checking)) return ZERNIO_CHECKING;
    return zernioText(setup.zernio, setup.zernioKey, setup.agentHasKey, { cloud: true, login: withLogin });
  };
  if (!login || usesZernioKey(keys)) {
    const { state } = keys.keys.zernio;
    // Zernio's answer counts only for the key that is there: after a save or a removal the last look at the set-up is of the key before.
    const seen = setup && (setup.zernio === 'no_key') === (state === 'none');
    return state !== 'unreadable' && seen ? (live(false) ?? KEY_TEXT[state]) : KEY_TEXT[state];
  }
  if (login.state === 'none') return { label: 'Not connected', variant: 'warning', help: null };
  if (login.state === 'reconnect') return { label: 'Connection ended', variant: 'danger', help: 'Chats and checks cannot read your ads.' };
  // A login that is there with no token now: Zernio gave no answer to its renewal. An ended one is `reconnect`.
  if (login.state === 'unavailable' || setup?.zernio === 'no_key')
    return { label: 'No answer', variant: 'neutral', help: 'Madison cannot use the connection right now. It tries again by itself.' };
  // "Connected" is Zernio's to say, not the stored login's.
  const text = live(true) ?? { label: reading ? 'Checking' : 'Not known', variant: 'neutral', help: null };
  return text.variant === 'success' && !login.mayWrite
    ? { label: 'View only', variant: 'neutral', help: 'Madison can see your ads, but can’t create alerts or change anything.' }
    : text;
}
