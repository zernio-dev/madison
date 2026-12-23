'use client';

import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/sonner';

import { SettingsPanel } from '../settings/SettingsPanel';
import { useUpdates, useUpdateSwitch } from './use-updates';

const TITLE = 'Check for new versions';

/** One row of Settings: the version that runs, and whether Madison looks for newer ones. */
export function UpdateSwitch() {
  const { data } = useUpdates();
  const change = useUpdateSwitch();
  const press = (on: boolean) =>
    change.mutate(on, {
      onError: (error) => void toast.error(error instanceof Error ? error.message : 'It was not saved. Try again.'),
    });
  return (
    <SettingsPanel
      title={TITLE}
      action={
        data ? (
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">Madison {data.version}</span>
            <Switch
              aria-label={TITLE}
              checked={change.isPending ? change.variables : data.on}
              disabled={change.isPending}
              onCheckedChange={press}
            />
          </div>
        ) : null
      }
    />
  );
}
