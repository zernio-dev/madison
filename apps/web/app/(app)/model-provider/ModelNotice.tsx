'use client';

import { useCallback, useState } from 'react';

import { hasZernioAccess } from '@madison/core/madison/setup/cloud-keys-contract';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { Button } from '@/components/ui/button';

import { useAccessNeed } from '../settings/access-need';
import { useCloudKeys } from '../settings/cloud-keys-api';
import { AskOwner } from '../settings/CloudKeysNotice';
import { useSetup } from '../setup/use-setup';
import { ModelPanel } from './ModelPanel';

/**
 * Over Monitoring while Madison has no model: the checks run, and its reviews wait. A member of a hosted workspace learns who adds one.
 * A key of Zernio that is missing or refused is said first (CloudKeysNotice, SetupBanner), and so is what Madison needs at Zernio
 * (AccessBar): there is one bar at a time.
 */
export function ModelNotice() {
  const { data: setup } = useSetup();
  const none = setup?.modelNone === true;
  const { data: keys } = useCloudKeys({ enabled: none && setup.cloud === true });
  const need = useAccessNeed();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const hasZernio = setup?.cloud ? keys !== undefined && hasZernioAccess(keys) : setup?.zernio !== 'no_key';
  const shown = none && setup.zernio !== 'wrong_key' && hasZernio && !need;
  const adds = !setup?.cloud || keys?.canChange === true;
  // The panel stays while it is open, also when one look at the agent service fails: a key that is half typed must not go away.
  return (
    <>
      {shown ? (
        <NoticeBar
          tone="neutral"
          title="Madison’s reviews need a model."
          action={
            adds ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
                Choose a model
              </Button>
            ) : undefined
          }
        >
          {adds ? null : <AskOwner to="add it" />}
        </NoticeBar>
      ) : null}
      <ModelPanel open={open} onClose={close} onReady={close} />
    </>
  );
}
