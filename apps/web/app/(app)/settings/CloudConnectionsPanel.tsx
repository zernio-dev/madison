'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';

import type { AdsConnection } from '@madison/core/madison';
import { CLOUD_PROVIDER_KEYS, CLOUD_PROVIDER_LABELS, type CloudKeys } from '@madison/core/madison/setup/cloud-keys-contract';

import { Button } from '@/components/ui/button';
import { ZernioMark } from '@/components/shell/ZernioLogo';
import { Megaphone, RefreshCw } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { useWait } from '@/hooks/use-wait';
import { PlatformTile } from '@/libs/platform-icons';

import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';
import { ConnectionRow } from '../setup/ConnectionRow';
import { adsText, ZERNIO_CHECKING } from '../setup/connection-text';
import { SETUP_KEY, useSetup } from '../setup/use-setup';
import { CLOUD_KEYS_KEY, keyHref, useCloudKeys } from './cloud-keys-api';
import { ProviderTile } from './CloudKeyRow';
import { cloudZernioText, KEY_TEXT, needsFix, usesZernioKey } from './connection-states';
import { Problem } from './Problem';
import { SettingsPanel } from './SettingsPanel';
import { useZernioAnswer } from './use-zernio-answer';
import { useConnectZernio } from './ZernioLoginField';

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

function ModelRow({ keys }: { keys: CloudKeys }) {
  const { provider, model } = keys.model;
  const name = CLOUD_PROVIDER_KEYS[provider];
  const text = KEY_TEXT[keys.keys[name].state];
  return (
    <ConnectionRow
      icon={<ProviderTile provider={provider} />}
      title={CLOUD_PROVIDER_LABELS[provider]}
      detail={model ?? 'Default model'}
      // With no button the state fits beside the name, also on a phone.
      tight={!(keys.canChange && needsFix(text))}
      text={text}
      actions={
        <Fix shown={keys.canChange && needsFix(text)} href={keyHref(name)}>
          Add key
        </Fix>
      }
    />
  );
}

function AdsRow({ connection, canChange }: { connection: AdsConnection; canChange: boolean }) {
  const { platform, customerId, adAccountName, name, state, checking } = connection;
  // The pill says the state, and the button beside it what to do.
  const known = state === 'not_found' ? { ...adsText(connection), label: 'Not found' } : adsText(connection);
  const text = checking ? ZERNIO_CHECKING : known;
  return (
    <ConnectionRow
      icon={<PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} />}
      title={MADISON_PLATFORM_LABELS[platform]}
      name={adAccountName ?? name}
      detail={customerId}
      tight={!(canChange && needsFix(text))}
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
  const answer = useZernioAnswer();
  const { waiting, problem, run } = useWait();
  const allow = useConnectZernio('settings');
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
    return (
      <SettingsPanel title="Connections">
        <div className="px-4 py-3">
          <Problem onRetry={() => void checkAgain()}>Madison couldn&apos;t read its connections.</Problem>
        </div>
      </SettingsPanel>
    );

  const { ads } = setup.data;
  const { canChange } = keys;
  const zernio = cloudZernioText(keys, answer.setup, answer.reading);
  const byKey = usesZernioKey(keys);
  const connects = keys.zernioLogin?.state === 'none' ? 'Connect' : 'Connect again';
  const mayAllow = canChange && zernio.label === 'View only';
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
          <Problem>{problem}</Problem>
        </div>
      ) : null}
      <div className="divide-y divide-border @container">
        <ConnectionRow
          icon={<PlatformTile platform="zernio" glyph={ZernioMark} />}
          title="Zernio"
          name={keys.zernioLogin?.workspaceName ?? null}
          tight={!mayAllow && !(canChange && needsFix(zernio))}
          text={zernio}
          actions={
            mayAllow ? (
              <Button type="button" size="sm" variant="outline" loading={allow.waiting} onClick={() => void allow.connect('allow')}>
                Allow changes
              </Button>
            ) : byKey ? (
              <Fix shown={canChange && needsFix(zernio)} href={keyHref('zernio')}>
                {keys.keys.zernio.state === 'set' ? 'Change key' : 'Add key'}
              </Fix>
            ) : (
              <Fix
                shown={canChange && needsFix(zernio)}
                href="/settings#zernio-login"
                label={connects === 'Connect' ? 'Connect Zernio' : undefined}
              >
                {connects}
              </Fix>
            )
          }
        >
          {allow.problem ? <Problem>{allow.problem}</Problem> : null}
        </ConnectionRow>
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
