'use client';

import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { RuleQuietHours } from '@madison/core/madison/user-rules/contract';

/** Zernio's default: from late evening to early morning. */
const DEFAULT_QUIET: RuleQuietHours = { from: '22:00', to: '06:00' };

/** Quiet hours: no check between two times of the ad account's day. From 22:00 to 06:00 spans midnight. Off is no quiet hours. */
export function QuietHoursField({
  value,
  onChange,
  disabled,
}: {
  value: RuleQuietHours | null;
  onChange: (quietHours: RuleQuietHours | null) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Switch
          id={`${id}-on`}
          checked={value !== null}
          disabled={disabled}
          onCheckedChange={(on) => onChange(on ? DEFAULT_QUIET : null)}
        />
        <label htmlFor={`${id}-on`} className="text-sm">
          Do not check at night
        </label>
      </div>
      {value ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quiet hours">
          <Input
            type="time"
            aria-label="Quiet from"
            className="w-32"
            value={value.from}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, from: event.target.value })}
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input
            type="time"
            aria-label="Quiet until"
            className="w-32"
            value={value.to}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, to: event.target.value })}
          />
        </div>
      ) : null}
    </div>
  );
}
