'use client';

import { type ReactNode, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';

import type { MadisonPlatform } from '@madison/core/madison/config';
import { ZERNIO_CONNECT_PATHS, type ZernioConnectFrom, type ZernioConnectWish } from '@madison/core/madison/setup/cloud-keys-contract';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { ZernioMark } from '@/components/shell/ZernioLogo';
import { Button } from '@/components/ui/button';
import { useWait } from '@/hooks/use-wait';
import { PlatformTile } from '@/libs/platform-icons';

import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';
import { useConnectAds } from '../setup/use-connect-ads';
import { useSetup } from '../setup/use-setup';
import { useZernioWay } from '../setup/zernio-way';
import { type AccessNeed, AccessNeedContext, accessNeedOf } from './access-need';
import { CLOUD_KEYS_KEY, closeRightBar, useCloudKeys } from './cloud-keys-api';
import { AskOwner } from './CloudKeysNotice';
import { STILL_VIEWS, TO_ALLOW, useCloseResult, useConnectZernio, useResult, VIEWS_ONLY, ZernioConnectNotice } from './ZernioLoginField';

/** The page of the app that this one is under: a person who goes to Zernio from here comes back to it. */
const fromOf = (path: string): ZernioConnectFrom =>
  (Object.entries(ZERNIO_CONNECT_PATHS) as [ZernioConnectFrom, string][]).find(
    ([, page]) => page !== '/' && (path === page || path.startsWith(`${page}/`)),
  )?.[0] ?? 'monitoring';

/**
 * The one bar over every page of a hosted workspace: what came of the way to Zernio, else what Madison needs from a person there. Not in the
 * set-up, which has its own rows. The pages under it learn what the bar says (`useAccessNeed`).
 */
export function AccessBar({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '/';
  const { data: keys } = useCloudKeys();
  const { data: setup } = useSetup();
  const result = useResult();
  const from = fromOf(path);
  const inSetup = from === 'setup';
  const still = result === 'still-read-only';
  const login = keys?.zernioLogin;
  // Settings has the right in its rows, so there the bar is only for a person who comes back from Zernio without it.
  const rightIsSaid =
    (from === 'settings' && !still) || (path === '/' && setup?.attention === true) || (login?.barClosed === true && !still);
  const found = inSetup ? null : accessNeedOf(keys, setup, { rightIsSaid });
  const kind = found?.kind ?? null;
  const platform = found?.kind === 'ads' ? found.platform : null;
  const need = useMemo<AccessNeed | null>(
    () => (kind === null ? null : kind === 'ads' ? (platform ? { kind, platform } : null) : { kind }),
    [kind, platform],
  );
  const saysResult = result !== null && !(still && kind === 'right');
  return (
    <AccessNeedContext value={need}>
      {inSetup ? null : saysResult ? (
        <ZernioConnectNotice ended={login?.state === 'reconnect'} from={from} />
      ) : need?.kind === 'zernio' ? (
        <ZernioEnded isOwner={keys?.canChange === true} from={from} />
      ) : need?.kind === 'ads' ? (
        <AdsLoginEnded isOwner={keys?.canChange === true} platform={need.platform} />
      ) : need?.kind === 'right' ? (
        <NoRight isOwner={keys?.canChange === true} still={still} from={from} />
      ) : null}
      {children}
    </AccessNeedContext>
  );
}

function ToZernio({ from, wish, children }: { from: ZernioConnectFrom; wish: ZernioConnectWish; children: string }) {
  const { waiting, problem, connect } = useConnectZernio(from);
  return (
    <>
      {problem ? (
        <span role="alert" className="text-sm">
          {problem}
        </span>
      ) : null}
      <Button type="button" size="sm" loading={waiting} onClick={() => void connect(wish)}>
        {children}
      </Button>
    </>
  );
}

/** The logo of whose connection it is, before the words. */
const Of = ({ logo, children }: { logo: ReactNode; children: ReactNode }) => (
  <span className="flex items-center gap-2">
    {logo}
    <span className="min-w-0">{children}</span>
  </span>
);

function ZernioEnded({ isOwner, from }: { isOwner: boolean; from: ZernioConnectFrom }) {
  return (
    <NoticeBar
      tone="warning"
      title={
        <Of logo={<PlatformTile platform="zernio" glyph={ZernioMark} size="sm" />}>
          Your Zernio connection has ended. Madison can’t see your ads.
        </Of>
      }
      action={
        isOwner ? (
          <ToZernio from={from} wish="connect">
            Connect again
          </ToZernio>
        ) : undefined
      }
    >
      {isOwner ? null : <AskOwner to="connect it again" />}
    </NoticeBar>
  );
}

/** Its login comes back to Ad accounts, where the row says how it ended. */
function AdsLoginEnded({ isOwner, platform }: { isOwner: boolean; platform: MadisonPlatform }) {
  const { step, problem, connect } = useConnectAds({ platform, from: 'accounts', onSaveEnd: () => undefined });
  const refused = useZernioWay(problem);
  return (
    <NoticeBar
      tone="warning"
      title={
        <Of logo={<PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="sm" />}>
          {`Your ${MADISON_PLATFORM_LABELS[platform]} connection has ended. Madison can’t check these ads.`}
        </Of>
      }
      action={
        isOwner ? (
          <>
            {refused.way ? (
              <Button asChild size="sm" variant="outline">
                <a href={refused.way.href} {...(refused.way.href.startsWith('/') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>
                  {refused.way.text}
                </a>
              </Button>
            ) : null}
            <Button type="button" size="sm" loading={step.kind === 'opening'} onClick={() => void connect(true)}>
              Connect again
            </Button>
          </>
        ) : undefined
      }
    >
      {!isOwner ? <AskOwner to="connect it again" /> : problem ? <span role="alert">{refused.text}</span> : null}
    </NoticeBar>
  );
}

function NoRight({ isOwner, still, from }: { isOwner: boolean; still: boolean; from: ZernioConnectFrom }) {
  const queryClient = useQueryClient();
  const { waiting, problem, run } = useWait();
  const closeResult = useCloseResult();
  const close = () =>
    run(async () => {
      queryClient.setQueryData(CLOUD_KEYS_KEY, await closeRightBar());
      if (still) closeResult();
    }, 'The bar is not closed. Try again.');
  return (
    <NoticeBar
      tone="warning"
      title={still ? STILL_VIEWS : VIEWS_ONLY}
      action={
        isOwner ? (
          <>
            <ToZernio from={from} wish="allow">
              Allow changes
            </ToZernio>
            <Button type="button" size="sm" variant="ghost" loading={waiting} onClick={() => void close()}>
              Close
            </Button>
          </>
        ) : undefined
      }
    >
      {!isOwner ? <AskOwner to="allow it" /> : problem ? <span role="alert">{problem}</span> : still ? TO_ALLOW : null}
    </NoticeBar>
  );
}
