'use client';

import { createContext, useContext } from 'react';

import type { SetupStatus } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

/**
 * What Madison needs from a person at Zernio, said by one bar over every page of a hosted workspace (AccessBar): the Zernio login ended, the
 * login of a watched ad account ended, or the login may only read, so there are no alerts.
 */
export type AccessNeed = { kind: 'zernio' } | { kind: 'ads'; platform: MadisonPlatform } | { kind: 'right' };

export const AccessNeedContext = createContext<AccessNeed | null>(null);

/** What the bar over this page says now, so no other part says it twice. Null: no bar, as in the set-up and on an own server. */
export const useAccessNeed = (): AccessNeed | null => useContext(AccessNeedContext);

/**
 * One at a time, in this order. What Madison cannot read now is no need. `rightIsSaid`: this person closed the bar of the right, or the page says
 * it by itself. A connection that does not work has a bar of its own on Monitoring (SetupBanner), which goes before the right.
 */
export function accessNeedOf(
  keys: Pick<CloudKeys, 'zernioLogin'> | undefined,
  setup: Pick<SetupStatus, 'ads' | 'zernio'> | undefined,
  { rightIsSaid }: { rightIsSaid: boolean },
): AccessNeed | null {
  const login = keys?.zernioLogin;
  if (!login) return null;
  if (login.state === 'reconnect') return { kind: 'zernio' };
  // A login of an ad platform where no ad account is chosen stops nothing.
  const ended = setup?.ads.find(({ state, customerId }) => state === 'reconnect' && customerId !== null);
  if (ended) return { kind: 'ads', platform: ended.platform };
  const reads = login.state === 'connected' && !login.mayWrite && setup?.zernio !== 'wrong_key';
  return reads && !rightIsSaid ? { kind: 'right' } : null;
}
