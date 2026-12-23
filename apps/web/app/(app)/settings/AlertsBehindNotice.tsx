'use client';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';

import { useCheckSave, useCheckSettings } from './check-settings-api';
import { CheckSaveState } from './CheckSaveState';

/**
 * Some of Madison's alerts at Zernio do not have the settings below: a save stopped half way, or an ad account from before is chosen
 * again. It stays until an owner brings them together, also after a reload.
 */
export function AlertsBehindNotice() {
  const { data: settings } = useCheckSettings();
  const save = useCheckSave();
  if (!settings?.alertsBehind) return null;
  if (!settings.canChange)
    return (
      <Callout tone="warning">
        Some of Madison&apos;s alerts in Zernio do not match the settings of the checks. An owner of the workspace can update them.
      </Callout>
    );
  return (
    <div className="space-y-2">
      <Callout
        tone="warning"
        action={
          <Button type="button" size="sm" variant="outline" loading={save.waiting} onClick={() => void save.start({ alerts: true })}>
            Update the alerts
          </Button>
        }
      >
        Some of Madison&apos;s alerts in Zernio do not match the settings of the checks.
      </Callout>
      <CheckSaveState save={save} />
    </div>
  );
}
