'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';

import type { AdsConnection } from '@madison/core/madison';
import {
  CLOUD_PROVIDER_KEYS,
  CLOUD_PROVIDER_LABELS,
  type CloudKeys,
  type CloudKeyState,
} from '@madison/core/madison/setup/cloud-keys-contract';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { Button } from '@/components/ui/button';
import { Callout, RetryCallout } from '@/components/ui/callout';
import { Megaphone, Plug, RefreshCw } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { useWait } from '@/hooks/use-wait';
import { PlatformTile } from '@/libs/platform-icons';

import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';
import { ConnectionRow } from '../setup/ConnectionRow';
import { adsText, type StateText, zernioText } from '../setup/connection-text';
import { SETUP_KEY, useSetup } from '../setup/use-setup';
import { CLOUD_KEYS_KEY, keyHref, useCloudKeys } from './cloud-keys-api';
import { SettingsPanel } from './SettingsPanel';

const KEY_TEXT: Record<CloudKeyState['state'], StateText> = {
  set: { label: 'Key saved', variant: 'success', help: null },
  none: { label: 'No key', variant: 'warning', help: null },
  unreadable: { label: 'Key not readable', variant: 'warning', help: 'Madison cannot open the saved key. Paste it again.' },
};

/** The way to the place that fixes a connection, only for an owner and only when something is to be done. `label`: its full name, where the text leaves out the name beside it. */
function Fix({ shown, href, label, children }: { shown: boolean; href: string; label?: string; children: ReactNode }) {
  return shown ? (
    <Button asChild size="sm" variant="outline">
      <Link href={href} aria-label={label}>
        {children}
      </Link>
    </Button>
  ) : null;
}

/** A state that nobody knows now is not one to fix: Check again is for that. */
const needsFix = ({ variant }: StateText) => variant === 'warning' || variant === 'danger';

function ModelRow({ keys }: { keys: CloudKeys }) {
  const { provider, model } = keys.model;
  const name = CLOUD_PROVIDER_KEYS[provider];
  const text = KEY_TEXT[keys.keys[name].state];
  return (
    <ConnectionRow
      icon={
        <span className="inline-flex size-6 shrink-0 items-center justify-center">
          <ProviderLogo provider={provider} />
        </span>
      }
      title={CLOUD_PROVIDER_LABELS[provider]}
      detail={model}
      text={text}
      actions={
        <Fix shown={keys.canChange && needsFix(text)} href={keyHref(name)}>
          Add the key
        </Fix>
      }
    />
  );
}

function AdsRow({ connection, canChange }: { connection: AdsConnection; canChange: boolean }) {
  const { platform, customerId, adAccountName, name } = connection;
  const text = adsText(connection);
  return (
    <ConnectionRow
      icon={<PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} />}
      title={MADISON_PLATFORM_LABELS[platform]}
      name={adAccountName ?? name}
      detail={customerId}
      text={text}
      actions={
        <Fix shown={canChange && needsFix(text)} href="/ad-accounts">
          Open Ad accounts
        </Fix>
      }
    />
  );
}

/**
 * The state of what a hosted workspace is connected to: Zernio, the model and the ad accounts that Madison works on, as the set-up reads
 * them. Everyone sees it. An owner gets a button to the place that fixes a connection.
 */
export function CloudConnectionsPanel() {
  const queryClient = useQueryClient();
  const setup = useSetup({ showsSteps: true });
  const { data: keys, isPending: keysPending } = useCloudKeys();
  const { waiting, problem, run } = useWait();
  const checkAgain = () =>
    run(
      () => Promise.all([SETUP_KEY, CLOUD_KEYS_KEY].map((queryKey) => queryClient.refetchQueries({ queryKey }, { throwOnError: true }))),
      'Madison could not check. Try again.',
    );
  if (setup.isPending || keysPending)
    return (
      <SettingsPanel title="Connections">
        <div className="px-4 py-3">
          <Skeleton className="h-24 w-full" aria-label="Loading the connections" />
        </div>
      </SettingsPanel>
    );
  if (!setup.data || !keys)
    return <RetryCallout onRetry={() => void checkAgain()}>Madison couldn&apos;t read its connections.</RetryCallout>;

  const { zernio, zernioKey, agentHasKey, ads } = setup.data;
  const { canChange } = keys;
  const login = keys.zernioLogin !== undefined;
  const zernioState = zernioText(zernio, zernioKey, agentHasKey, { cloud: true, login });
  const chosen = ads.filter(({ customerId }) => customerId !== null);
  return (
    <SettingsPanel
      title="Connections"
      action={
        <Button type="button" size="sm" variant="outline" loading={waiting} onClick={() => void checkAgain()}>
          {waiting ? null : <RefreshCw />}
          {waiting ? 'Checking…' : 'Check again'}
        </Button>
      }
    >
      {problem ? (
        <div className="px-4 pt-3">
          <Callout tone="danger">{problem}</Callout>
        </div>
      ) : null}
      <div className="divide-y divide-border @container">
        <ConnectionRow
          icon={<PlatformTile platform="zernio" glyph={Plug} />}
          title="Zernio"
          name={keys.zernioLogin?.workspaceName ?? null}
          text={zernioState}
          actions={
            <Fix
              shown={canChange && (zernio === 'no_key' || zernio === 'wrong_key')}
              href={login ? '/settings#zernio-login' : keyHref('zernio')}
              label={login ? 'Connect Zernio' : undefined}
            >
              {login ? 'Connect' : 'Add the key'}
            </Fix>
          }
        />
        <ModelRow keys={keys} />
        {chosen.map((connection) => (
          <AdsRow key={connection.platform} connection={connection} canChange={canChange} />
        ))}
        {chosen.length === 0 ? (
          <ConnectionRow
            icon={<PlatformTile platform="ads" glyph={Megaphone} />}
            title="Ad accounts"
            text={{ label: 'None chosen', variant: 'warning', help: null }}
            actions={
              <Fix shown={canChange} href="/ad-accounts">
                Choose an ad account
              </Fix>
            }
          />
        ) : null}
      </div>
    </SettingsPanel>
  );
}
