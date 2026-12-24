'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';

import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { type RefusalWords, refusalWordsOf, type ZernioPage, zernioPageOf } from '@madison/core/madison/setup/connect-contract';

import { toast } from '@/components/ui/sonner';

import { getJson } from '../paged-list';
import { MADISON_PLATFORM_LABELS } from '../platform';
import { DoInZernioFirst, readConnect } from './connect-api';
import { needsLogin } from './connection-text';
import { forgetLogin, markTold, onLoginElsewhere, type StartedLogin, startedLogin } from './started-login';
import { lookForOtherConnection } from './use-other-connection';
import { SETUP_KEY } from './use-setup';

/**
 * How the login of an ad platform goes, for its row. `platform` is null while only the server knows it: the person came back in a
 * browser that did not start the login. `retry`: what Try again does, the login once more or only the question how it ended. `again`:
 * the login was a new sign-in for the account that is chosen already; a problem has it only where this browser started the login. `page`:
 * the person has something to do in Zernio first, on this page of it. `open`: the login has no result; it was left, or it goes on elsewhere.
 * `stillEnded`: the login worked, and the ad account still has the one that ended.
 */
export type LoginReturn = { platform: MadisonPlatform | null } & (
  | { kind: 'checking'; text: string }
  | { kind: 'connected' }
  | {
      kind: 'problem';
      text: string;
      tone: 'danger' | 'info';
      retry: 'connect' | 'check';
      again?: boolean;
      page?: ZernioPage;
      open?: true;
      stillEnded?: true;
    }
);

/** No login to tell about: for a page that shows the connections with no way back from a login. */
export const NO_LOGIN: ConnectReturnState = { returned: null, clear: () => undefined, checkAgain: () => undefined };

export interface ConnectReturnState {
  returned: LoginReturn | null;
  /** A login with no result that the page asked about before: only its row says it, and no page opens or waits for it. */
  unfinished?: LoginReturn | null;
  /** The row took the result, or the person started something else. */
  clear: () => void;
  /** Asks again how the login ended, after a question that got no answer. */
  checkAgain: () => void;
}

/** What Zernio puts on the way back (`redirectUrl` of the login), besides the state of Madison. None of it is believed: Zernio is asked how it ended. */
const ZERNIO_PARAMS = [
  ...['connected', 'accountId', 'profileId', 'profile', 'username', 'platform'],
  ...[
    'error',
    'error_message',
    'error_reason',
    'retry_after',
    'is_user_fixable',
    'platform_error',
    'platform_error_reason',
    'platform_error_description',
  ],
  // Of a refusal: `error_reason` and the first two here are read, as words of a fixed list.
  ...['reason', 'can_add_card', 'dashboard_url'],
];

/** Zernio can send the person back a moment before it has the result: the question is asked again for this long. */
const SETTLES_MS = 20 * 1000;
const ASK_EVERY_MS = 2500;
/** As the word after a save on the row (use-connect-ads.ts). */
const SAID_MS = 4 * 1000;
const UNKNOWN = 'This login link is old or was already used. If your account is not listed below, connect it again.';

const notFinished = (platform: MadisonPlatform, again?: boolean): LoginReturn => ({
  platform,
  kind: 'problem',
  tone: 'info',
  retry: 'connect',
  again,
  open: true,
  text: `The ${MADISON_PLATFORM_LABELS[platform]} login was not finished.`,
});

/** What a page says with no row to look at: not that a login has no result, because the platform can have a connected account. */
export const forPage = (returned: LoginReturn | null): LoginReturn | null =>
  returned?.kind === 'problem' && returned.open ? null : returned;

/** `outcome`: Zernio said already how the login ended, which it says once; only the look at the ad account is asked again. */
type Ask = Pick<StartedLogin, 'state'> & {
  login: StartedLogin | null;
  cameBack: boolean;
  words?: RefusalWords;
  outcome?: Awaited<ReturnType<typeof readConnect>>;
};

/** The row's state in the set-up answer that the page has, until the new look has it from Zernio. Of a chosen ad account only a look knows it. */
const connectedRow = (row: AdsConnection): AdsConnection =>
  row.customerId === null && needsLogin(row.state) ? { ...row, state: 'not_chosen' } : row;

/**
 * The connection as Zernio has it after now; null when that look gave no answer. Not the look of the page (use-setup.ts): that one can be on
 * its way since before the login ended, and it keeps an older answer when Zernio gives none.
 */
async function lookAgain(queryClient: QueryClient, platform: MadisonPlatform): Promise<AdsConnection | null> {
  const answer = await getJson<SetupAnswer>('/api/setup').catch(() => null);
  if (!answer) return null;
  await queryClient.cancelQueries({ queryKey: SETUP_KEY });
  queryClient.setQueryData(SETUP_KEY, answer);
  const row = answer.ads.find((ads) => ads.platform === platform);
  return row && !row.checking && row.state !== 'unknown' ? row : null;
}

/** The login worked, and the ad account still has the one that ended. `ofChosen` as in ConnectOutcome. */
function stillEnded(name: string, customerId: string | null, ofChosen: boolean | undefined): string {
  if (ofChosen) return `Zernio still says that the ${name} connection has ended. Try again.`;
  const needs = ofChosen === false ? 'still uses the one that ended' : 'still needs its own login';
  return `The new login is connected, but ad account ${customerId} ${needs}. Try again with the login of this ad account.`;
}

/**
 * The person comes back from Zernio's login to `?connect=<state>`, or with no such address: Back, a login that they closed, another tab.
 * Then this browser still knows the login that it started (started-login.ts). The state names the login: Zernio is asked how it ended
 * through Madison's server, so text in the address cannot say anything on this page. The address is cleaned, so a reload does not ask
 * again. A login that had no result is not asked about again: a reload says it from what the browser knows. The result is for the row,
 * where it stays. Used by the page, not by the row: the question starts while the set-up still loads.
 */
export function useConnectReturn(): ConnectReturnState {
  const queryClient = useQueryClient();
  const [returned, setReturned] = useState<LoginReturn | null>(null);
  const [unfinished, setUnfinished] = useState<LoginReturn | null>(null);
  /** The last question, for Try again, and its number: an older one that answers late is dropped. */
  const last = useRef<Ask | null>(null);
  const asks = useRef(0);
  const looked = useRef(false);

  const check = useCallback(
    async (ask: Ask) => {
      last.current = ask;
      const number = ++asks.current;
      const show = (next: LoginReturn | null) => {
        if (number === asks.current) setReturned(next);
      };
      const known = ask.login?.platform ?? null;
      const again = ask.login?.again;
      const label = known ? `${MADISON_PLATFORM_LABELS[known]} ` : '';
      const text = ask.cameBack ? 'Connecting your account…' : `Checking your ${label}login…`;
      setUnfinished(null);
      show({ platform: known, kind: 'checking', text });
      let looked = false;
      try {
        const until = Date.now() + (ask.cameBack ? SETTLES_MS : 0);
        const isLast = () => Date.now() >= until;
        let noMore = isLast();
        let outcome = ask.outcome ?? (await readConnect(ask.state, ask.words, noMore));
        while (outcome?.status === 'pending' && !noMore) {
          show({ platform: outcome.platform, kind: 'checking', text });
          await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
          if (number !== asks.current) return;
          noMore = isLast();
          outcome = await readConnect(ask.state, ask.words, noMore);
        }
        if (number !== asks.current) return;
        if (outcome?.status === 'pending') markTold(ask.state);
        else forgetLogin(ask.state);
        if (!outcome) {
          // Not a login that Madison knows: old, of another person, or one that another tab has read already.
          show(ask.cameBack ? { platform: known, kind: 'problem', tone: 'info', retry: 'connect', again, text: UNKNOWN } : null);
          return;
        }
        const { platform, status, message, denied, zernioPage, ofChosen } = outcome;
        const name = MADISON_PLATFORM_LABELS[platform];
        if (status === 'connected' && again) {
          // Another login can have worked: only a look at the ad account's own one says that it is back.
          looked = true;
          last.current = { ...ask, outcome };
          const row = await lookAgain(queryClient, platform);
          if (row?.state === 'reconnect') await lookForOtherConnection(queryClient, row);
          if (number !== asks.current) return;
          const problem = { platform, kind: 'problem', again } as const;
          if (!row) show({ ...problem, tone: 'danger', retry: 'check', text: `Madison could not check the ${name} login. Try again.` });
          else if (row.state === 'reconnect') {
            const why = stillEnded(name, row.customerId, ofChosen);
            show({ ...problem, tone: 'danger', retry: 'connect', stillEnded: true, text: why });
          } else {
            show(null);
            if (row.state === 'connected') toast.success(`${name} is connected again.`, { duration: SAID_MS });
          }
        } else if (status === 'connected') {
          queryClient.setQueryData<SetupAnswer>(
            SETUP_KEY,
            (seen) => seen && { ...seen, ads: seen.ads.map((row) => (row.platform === platform ? connectedRow(row) : row)) },
          );
          show({ platform, kind: 'connected' });
        } else if (status === 'pending') {
          show(notFinished(platform, again));
        } else {
          // The platform is connected already: only the new login is not.
          const what = again ? `The new ${name} login` : name;
          const why = denied
            ? `${what} is not connected, because access was not allowed. Try again and allow access to your ad accounts.`
            : [`${what} is not connected.`, message].filter(Boolean).join(' ');
          show({ platform, kind: 'problem', tone: 'danger', retry: 'connect', again, text: why, page: zernioPageOf(zernioPage) });
        }
      } catch (error) {
        const why = error instanceof Error ? error.message : 'Try again.';
        show({
          platform: known,
          kind: 'problem',
          tone: 'danger',
          retry: 'check',
          text: `Madison could not check the ${label}login. ${why}`,
          page: error instanceof DoInZernioFirst ? error.page : undefined,
        });
      } finally {
        if (!looked) void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
      }
    },
    [queryClient],
  );

  useEffect(() => {
    const look = () => {
      const login = startedLogin();
      const url = new URL(window.location.href);
      const state = url.searchParams.get('connect');
      if (state === null) {
        if (login?.told) setUnfinished(notFinished(login.platform, login.again));
        else if (login) void check({ state: login.state, login, cameBack: false });
        return;
      }
      const words = refusalWordsOf(url.searchParams);
      for (const name of ['connect', ...ZERNIO_PARAMS]) url.searchParams.delete(name);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      // Next takes an address over only from a call without its own state, and only once the page is up: else it writes the login's
      // parameters back at the next refresh, and a reload then says that the link is old.
      setTimeout(() => window.history.replaceState(null, '', window.location.href));
      void check({ state, login: login?.state === state ? login : null, cameBack: true, words });
    };
    // Once, also where React runs an effect twice: the first look takes the state out of the address.
    if (!looked.current) {
      looked.current = true;
      look();
    }
    // Back from the login page can show this page again as it was, from the browser's cache.
    const shownAgain = (event: PageTransitionEvent) => {
      if (event.persisted) look();
    };
    window.addEventListener('pageshow', shownAgain);
    return () => window.removeEventListener('pageshow', shownAgain);
  }, [check]);

  const clear = useCallback(() => {
    asks.current++;
    setReturned(null);
    setUnfinished(null);
  }, []);
  // Another tab finished the login, or started one: "not finished" is not true here any more, and the row reads its state again.
  useEffect(
    () =>
      onLoginElsewhere(() => {
        if (startedLogin()?.told) return;
        setUnfinished(null);
        setReturned((now) => (now?.kind === 'problem' && now.open ? null : now));
        void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
      }),
    [queryClient],
  );
  const checkAgain = useCallback(() => {
    if (last.current) void check(last.current);
  }, [check]);
  return { returned, unfinished, clear, checkAgain };
}
