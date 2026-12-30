'use client';

import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';

import { useCheckSave, useCheckSettings } from './check-settings-api';
import { CheckSaveState } from './CheckSaveState';

const BEHIND = "Some of Madison's alerts in Zernio do not match the settings of the checks.";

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
      <NoticeBar tone="warning" title={BEHIND}>
        The owner of the workspace can update them.
      </NoticeBar>
    );
  return (
    <div className="space-y-2">
      <NoticeBar
        tone="warning"
        title={BEHIND}
        action={
          <Button type="button" size="sm" variant="outline" loading={save.waiting} onClick={() => void save.start({ alerts: true })}>
            Update the alerts
          </Button>
        }
      />
      <CheckSaveState save={save} />
    </div>
  );
}
