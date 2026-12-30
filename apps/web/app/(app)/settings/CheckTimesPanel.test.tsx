// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AlertChanges, CheckSettingsAnswer, CheckSettingsSaved } from '@madison/core/madison/setup/check-settings-contract';

import { AlertsBehindNotice } from './AlertsBehindNotice';
import { CheckTimesPanel } from './CheckTimesPanel';

vi.mock('../use-moment', () => ({ useMoment: () => (iso: string) => `at ${iso}` }));
vi.mock('@/hooks/use-viewer-time-zone', () => ({ useViewerTimeZone: () => 'Europe/Madrid' }));

const settings: CheckSettingsAnswer = {
  spend: [],
  times: { timeZone: 'UTC', daily: { hour: 6 }, weekly: { day: 1, hour: 6 } },
  nextRuns: { hourly: null, daily: '2026-12-23T06:00:00.000Z', weekly: '2026-12-28T06:00:00.000Z', timeZone: 'UTC' },
  alertsBehind: false,
  canChange: true,
};
const { canChange: _canChange, ...plain } = settings;
const moved = { ...plain, times: { ...plain.times, daily: { hour: 9 } } };

let answer: CheckSettingsAnswer;
let alerts: AlertChanges;
let saves: CheckSettingsSaved[];
let sent: { url: string; method: string; body: unknown }[];

beforeAll(() => {
  // What Radix's list needs, and jsdom does not have.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  answer = settings;
  alerts = { change: [], kept: [], closes: false, refused: [], version: 'v1' };
  saves = [{ saved: true, changed: 0, old: [], kept: [], problem: null, settings: moved }];
  sent = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method || init.method === 'GET') return Response.json(answer);
      sent.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
      return Response.json(url.endsWith('/preview') ? alerts : saves.shift());
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (node = <CheckTimesPanel />) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
async function chooseNine() {
  await userEvent.click(await screen.findByRole('combobox', { name: 'Daily check' }));
  await userEvent.click(await screen.findByRole('option', { name: '09:00' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
}

describe('the times of the checks', () => {
  it('shows an owner the times and the next checks, and saves only what they changed', async () => {
    show();
    expect(await screen.findByText('at 2026-12-23T06:00:00.000Z')).toBeTruthy();
    expect(screen.getByText('at 2026-12-28T06:00:00.000Z')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

    await chooseNine();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    const body = { times: { dailyHour: 9 } };
    expect(sent).toEqual([
      { url: '/api/settings/checks/preview', method: 'POST', body },
      { url: '/api/settings/checks', method: 'PATCH', body: { ...body, seen: 'v1' } },
    ]);
    expect(screen.getByRole('combobox', { name: 'Daily check' }).textContent).toContain('09:00');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says how many alerts change and which stay, and saves nothing before the yes', async () => {
    alerts = { change: ['1 - (Google) Spend', '2 - (Google) Clicks'], kept: ['Mine'], closes: false, refused: [], version: 'v1' };
    show();
    await chooseNine();
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Save, and change 2 alerts in Zernio?')).toBeTruthy();
    // One on each line, without the number and the network that they carry in Zernio.
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Spend', 'Clicks', 'Mine']);
    expect(dialog.getByText('A person changed these, so they stay as they are:')).toBeTruthy();
    expect(sent).toHaveLength(1);

    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toHaveLength(1);
    // The choice is still there to save.
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent.at(-1)?.method).toBe('PATCH');
  });

  it('names the network of each alert when a save changes the alerts of both', async () => {
    alerts = { change: ['1 - (Google) Spend', '1 - (Meta) Spend'], kept: [], closes: false, refused: [], version: 'v1' };
    show();
    await chooseNine();
    const items = within(await screen.findByRole('dialog')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Spend (Google)', 'Spend (Meta)']);
  });

  it('names no alert when all are changed and only the settings are not saved', async () => {
    alerts = { change: ['1 - Spend'], kept: [], closes: false, refused: [], version: 'v1' };
    const problem = 'The alerts are changed, but the settings are not saved: Zernio took too long.';
    saves = [{ saved: false, changed: 1, old: [], kept: [], problem, settings: { ...plain, alertsBehind: true } }];
    show();
    await chooseNine();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText(problem)).toBeTruthy();
    expect(alert.queryByText(/Still as before/)).toBeNull();
    expect(alert.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('names the alerts that are left when Zernio stops half way, with Try again', async () => {
    alerts = { change: ['1 - Spend', '2 - Clicks'], kept: [], closes: false, refused: [], version: 'v1' };
    const stopped = {
      saved: false,
      changed: 1,
      old: ['2 - Clicks'],
      kept: [],
      problem: 'The setting is not saved.',
      settings: { ...plain, alertsBehind: true },
    };
    saves = [stopped, { ...stopped, saved: true, old: [], problem: null, settings: moved }];
    show();
    await chooseNine();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText('The setting is not saved.')).toBeTruthy();
    expect(alert.getByText('1 alert changed. Still as before:')).toBeTruthy();
    expect(alert.getByRole('listitem').textContent).toBe('2 - Clicks');
    expect(screen.queryByText('Saved.')).toBeNull();

    alerts = { change: ['2 - Clicks'], kept: [], closes: true, refused: [], version: 'v1' };
    // Another choice in the meantime: Try again still means the save that stopped.
    await userEvent.click(screen.getByRole('combobox', { name: 'Daily check' }));
    await userEvent.click(await screen.findByRole('option', { name: '06:00' }));
    await userEvent.click(alert.getByRole('button', { name: 'Try again' }));
    const again = within(await screen.findByRole('dialog'));
    expect(again.getByText(/open alerts of these close/)).toBeTruthy();
    await userEvent.click(again.getByRole('button', { name: 'Save' }));
    expect(sent.at(-1)?.body).toEqual({ times: { dailyHour: 9 }, seen: 'v1' });
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a member the times, with nothing to change', async () => {
    answer = {
      ...settings,
      canChange: false,
      times: { ...settings.times, daily: 'own', weekly: 'off' },
      nextRuns: { ...settings.nextRuns, weekly: null },
    };
    show();
    expect(await screen.findByText('Own schedule')).toBeTruthy();
    expect(screen.getAllByText('Off')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

describe('the notice of alerts that do not match the settings', () => {
  it('lets an owner update them after the question, and goes away', async () => {
    answer = { ...settings, alertsBehind: true };
    alerts = { change: ['1 - Spend'], kept: [], closes: true, refused: [], version: 'v1' };
    saves = [{ saved: true, changed: 1, old: [], kept: [], problem: null, settings: plain }];
    show(<AlertsBehindNotice />);
    await userEvent.click(await screen.findByRole('button', { name: 'Update the alerts' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(sent).toEqual([{ url: '/api/settings/checks/preview', method: 'POST', body: { alerts: true } }]);
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText(/do not match the settings/)).toBeNull());
  });

  it('tells a member whom to ask, and is not there when the alerts match', async () => {
    answer = { ...settings, alertsBehind: true, canChange: false };
    show(<AlertsBehindNotice />);
    expect(await screen.findByText(/The owner of the workspace can update them/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    answer = settings;
    show(
      <>
        <AlertsBehindNotice />
        <CheckTimesPanel />
      </>,
    );
    expect(await screen.findByRole('combobox', { name: 'Daily check' })).toBeTruthy();
    expect(screen.queryByText(/do not match the settings/)).toBeNull();
  });
});
