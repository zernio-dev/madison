'use client';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import ConfirmDialog from '@/components/ui/confirm-dialog';

import { plainRuleName } from '../rules/RuleName';
import type { CheckSave } from './check-settings-api';

const alertsOf = (count: number) => (count === 1 ? '1 alert' : `${count} alerts`);

const NETWORK = /^\d+ - \((Google|Meta)\) /;

/** Alerts, one on each line, by their plain names. The network follows a name only where both networks are in one list. */
function AlertList({ intro, names }: { intro: string; names: string[] }) {
  const networks = new Set(names.map((name) => NETWORK.exec(name)?.[1]).filter(Boolean));
  const shown = (name: string) => {
    const network = NETWORK.exec(name)?.[1];
    return network && networks.size > 1 ? `${plainRuleName(name)} (${network})` : plainRuleName(name);
  };
  return (
    <div className="space-y-1">
      <p>{intro}</p>
      <ul className="list-disc space-y-1 pl-5">
        {names.map((name) => (
          <li key={name}>{shown(name)}</li>
        ))}
      </ul>
    </div>
  );
}

/** What a save of the check settings asks before it, and what came of it. */
export function CheckSaveState({ save }: { save: CheckSave }) {
  const { asked, stopped, problem, saved, waiting } = save;
  const change = asked?.alerts.change ?? [];
  const kept = asked?.alerts.kept ?? [];
  const refused = asked?.alerts.refused ?? [];
  return (
    <>
      {saved && !problem ? (
        <p role="status" className="text-sm text-foreground">
          Saved.
        </p>
      ) : null}
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {stopped ? (
        <Callout
          tone="danger"
          title={stopped.problem ?? undefined}
          action={
            <Button type="button" size="sm" variant="outline" loading={waiting} onClick={() => void save.retry()}>
              Try again
            </Button>
          }
        >
          {stopped.old.length > 0 ? (
            <AlertList intro={`${alertsOf(stopped.changed)} changed. Still as before:`} names={stopped.old} />
          ) : null}
        </Callout>
      ) : null}
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => {
          if (!open && !waiting) save.cancel();
        }}
        title={change.length > 0 ? `Save, and change ${alertsOf(change.length)} in Zernio?` : 'Save this change?'}
        consequences={
          change.length > 0 && asked?.alerts.closes
            ? ['The open alerts of these close. The next check opens them again if the problem is still there.']
            : undefined
        }
        extra={
          <div
            role="group"
            aria-label="Alerts"
            // Reached with the keyboard too: a long list scrolls in here, and the buttons stay in view.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="max-h-[40dvh] space-y-3 overflow-y-auto rounded-lg border border-border p-3 text-sm text-foreground"
          >
            {change.length > 0 ? <AlertList intro="Madison changes its own alerts:" names={change} /> : null}
            {kept.length > 0 ? <AlertList intro="A person changed these, so they stay as they are:" names={kept} /> : null}
            {refused.length > 0 ? (
              <AlertList intro="Zernio keeps no hourly numbers for this ad account now, so these stay as they are:" names={refused} />
            ) : null}
          </div>
        }
        confirmLabel="Save"
        destructive={false}
        loading={waiting}
        onConfirm={save.confirm}
      />
    </>
  );
}
