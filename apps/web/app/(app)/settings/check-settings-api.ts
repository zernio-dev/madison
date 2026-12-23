'use client';

import { useState } from 'react';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';

import type {
  AlertChanges,
  CheckSettingsAnswer,
  CheckSettingsChange,
  CheckSettingsSave,
  CheckSettingsSaved,
} from '@madison/core/madison/setup/check-settings-contract';

import { useWait } from '@/hooks/use-wait';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';

import { getJson, MADISON_QUERY_KEY, readError } from '../paged-list';
import { SETUP_KEY } from '../setup/use-setup';

const CHECKS_API = '/api/settings/checks';
const CHECKS_KEY = [...MADISON_QUERY_KEY, 'check-settings'];
/** Zernio takes the alerts one after the other: a save of many takes longer than another write. */
const SAVE_LIMIT_MS = 90_000;

export const useCheckSettings = () =>
  useQuery({ queryKey: CHECKS_KEY, queryFn: () => getJson<CheckSettingsAnswer>(CHECKS_API), staleTime: 30 * 1000, retry: false });

async function send<T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  change: CheckSettingsChange | CheckSettingsSave | { customerId: string },
): Promise<T> {
  const response = await timedFetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
    limitMs: SAVE_LIMIT_MS,
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, 'The change is not saved. Try again.'));
  return (await response.json()) as T;
}

/** Clears the usual daily spend that a person set for an ad account: Madison works it out from then on. */
export const clearUsualSpend = (customerId: string) => send<CheckSettingsAnswer>(`${CHECKS_API}/spend`, 'DELETE', { customerId });

export const keepCheckSettings = (queryClient: QueryClient, answer: CheckSettingsAnswer) =>
  queryClient.setQueryData<CheckSettingsAnswer>(CHECKS_KEY, answer);

/**
 * The save of a change of the check settings. It first asks what the change does with Madison's alerts at Zernio. With something to say
 * (`asked`), the person confirms it; else it saves at once. `stopped`: Zernio stopped half way, and the same save does what is left.
 */
export function useCheckSave(onSaved: () => void = () => {}) {
  const queryClient = useQueryClient();
  const { data: settings } = useCheckSettings();
  const { waiting, problem, run } = useWait();
  const [asked, setAsked] = useState<{ change: CheckSettingsChange; alerts: AlertChanges } | null>(null);
  const [stopped, setStopped] = useState<{ change: CheckSettingsChange; answer: CheckSettingsSaved } | null>(null);
  const [saved, setSaved] = useState(false);

  const write = async (change: CheckSettingsChange, seen: string) => {
    const answer = await send<CheckSettingsSaved>(CHECKS_API, 'PATCH', { ...change, seen });
    queryClient.setQueryData<CheckSettingsAnswer>(CHECKS_KEY, (known) => ({ canChange: known?.canChange ?? true, ...answer.settings }));
    // The set-up says the next runs too.
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    setStopped(answer.saved ? null : { change, answer });
    setSaved(answer.saved);
    if (answer.saved) onSaved();
  };
  const start = (change: CheckSettingsChange) => {
    setSaved(false);
    setStopped(null);
    return run(async () => {
      const alerts = await send<AlertChanges>(`${CHECKS_API}/preview`, 'POST', change);
      if (alerts.change.length + alerts.kept.length + alerts.refused.length > 0) setAsked({ change, alerts });
      else await write(change, alerts.version);
    }, 'The change is not saved. Try again.');
  };
  const confirm = async () => {
    if (!asked) return;
    const done = await run(() => write(asked.change, asked.alerts.version), 'The change is not saved. Try again.');
    setAsked(null);
    // With no answer the change can still be there: the page looks again.
    if (!done) void queryClient.invalidateQueries({ queryKey: CHECKS_KEY });
  };
  return {
    waiting,
    problem,
    asked,
    // Gone when the alerts match again, for example after "Update the alerts".
    stopped: settings?.alertsBehind ? (stopped?.answer ?? null) : null,
    saved,
    start,
    /** The change that stopped, not what the fields say now. */
    retry: () => (stopped ? start(stopped.change) : Promise.resolve(false)),
    confirm,
    cancel: () => setAsked(null),
    touched: () => setSaved(false),
  };
}
export type CheckSave = ReturnType<typeof useCheckSave>;
