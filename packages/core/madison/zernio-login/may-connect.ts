import type { InstallOwner } from './install-owner';
import { type GivenWorkspace, keepsWorkspace, type ZernioUse } from './keep-workspace';

/** Who came back from Zernio, as Zernio says it for the new login or for a typed key: never what the browser says. */
export interface ZernioPerson {
  zernioUserId: string;
  zernioWorkspaceId: string | null;
}

/** What Zernio says of the API key on file. `refused`: Zernio does not accept it any more. `unknown`: no clear answer. */
export type KeyOnFile = { state: 'none' | 'refused' | 'unknown' } | ({ state: 'known' } & ZernioPerson);

/** What the install calls Zernio with from now on, when the check says yes. */
export type NewCredential = ZernioPerson & GivenWorkspace;

export interface InstallState {
  owner: InstallOwner;
  /** The key that somebody typed, when the install has one. */
  key: KeyOnFile;
  /** The Zernio workspace that the install works with: of its login, of its key, or of the last one that it had. Null when nothing says it. */
  known: string | null;
  /** What ties the install to that workspace (keep-workspace.ts). */
  use: ZernioUse;
  /** False on a new install: its ad accounts are only text of madison.yaml then, and any workspace may come. */
  everConnected: boolean;
  /** This browser has a session of the owner: the switch in Settings, not the sign-in page. */
  signedIn: boolean;
  /** Somebody used this install before: a user, a stored key (also one that does not open), or data of another company folder. */
  used: boolean;
}

export type ConnectVerdict =
  | 'allowed'
  | 'not_owner'
  | 'other_workspace'
  | 'key_not_checked'
  | 'key_refused'
  | 'owner_not_known'
  | 'start_again';

/**
 * Whether this person is the owner of this self-hosted install:
 * - The install knows its owner: only that Zernio user, also in a browser with a session.
 * - It has a key and does not know its owner yet (an install of before the login): the person of the key, as Zernio says it, also in a
 *   browser with a session. When Zernio does not say whose the key is, somebody who is signed in already, since they typed that key.
 * - It has neither: only a Madison that nobody used. An install with data and nothing that names its owner takes nobody.
 */
function isOwner({ owner, key, signedIn, used }: InstallState, person: ZernioPerson): ConnectVerdict {
  if (owner.state === 'unreadable') return 'owner_not_known';
  if (owner.state === 'known') return owner.zernioUserId === person.zernioUserId ? 'allowed' : 'not_owner';
  if (key.state === 'known') return key.zernioUserId === person.zernioUserId ? 'allowed' : 'not_owner';
  if (signedIn) return 'allowed';
  if (key.state === 'none') return used ? 'owner_not_known' : 'allowed';
  return key.state === 'refused' ? 'key_refused' : 'key_not_checked';
}

/**
 * Whether this person may sign in. The install keeps what it calls Zernio with, so their Zernio workspace does not matter.
 * `start_again`: the login or the key that was in use at the start of this sign-in is gone (scripts/new-owner), so nothing says who the
 * owner is. A sign-in makes nobody the owner: the next press of the button does.
 */
export function maySignIn(state: InstallState, person: ZernioPerson): ConnectVerdict {
  if (state.owner.state === 'none' && state.key.state === 'none' && !state.used) return 'start_again';
  return isOwner({ ...state, signedIn: false }, person);
}

/**
 * Whether the install may call Zernio as this person from now on. They are the owner (`isOwner`), and their login or key is of the
 * Zernio workspace that the install works with, once it has an ad account or a rule there (`keepsWorkspace`).
 */
export function mayConnect(state: InstallState, person: NewCredential): ConnectVerdict {
  const verdict = isOwner(state, person);
  if (verdict !== 'allowed') return verdict;
  // The workspace of a key that Zernio does not answer for cannot be compared, so the switch waits for an answer.
  if (!state.known && state.key.state === 'unknown') return 'key_not_checked';
  return !state.everConnected || keepsWorkspace(state.use, state.known, person) ? 'allowed' : 'other_workspace';
}
