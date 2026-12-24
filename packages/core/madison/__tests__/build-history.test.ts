import { describe, expect, it } from 'vitest';
import { buildHistory } from '../feed/build-history';
import type { EventRow, Problem } from '../types';

const problem = { id: 'f1', headline: 'Bike bags is spending much faster than usual' } as Problem;
const event = (overrides: Partial<EventRow>): EventRow => ({
  id: 'e',
  customerId: 'c',
  findingId: 'f1',
  type: 'opened',
  at: new Date('2026-10-08T17:00:00Z'),
  actor: 'madison',
  severity: 'warn',
  campaignId: null,
  adGroupId: null,
  details: null,
  sweepId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  workspaceId: 'zernio',
  ...overrides,
});
const run = (events: EventRow[]) => buildHistory({ problems: [problem], events, timeZone: 'Europe/Madrid' });

describe('buildHistory', () => {
  it('labels each step in the life of a problem and keeps the problem as the text, in the order given', () => {
    const items = run([
      event({ id: 'd', type: 'resolved', details: { reason: 'no longer detected' } }),
      event({ id: 'c', type: 'snoozed', actor: 'leo@example.com', details: { until: '2026-10-09T17:00:00.000Z' } }),
      event({ id: 'b', type: 'escalated', severity: 'critical', details: { fromSeverity: 'warn', toSeverity: 'critical' } }),
      event({ id: 'a', type: 'opened' }),
    ]);
    expect(items.map((i) => [i.tone, i.label, i.detail])).toEqual([
      ['good', 'Back to normal', undefined],
      ['muted', 'Snoozed', 'By leo@example.com, until Fri 9 Oct, 19:00'],
      ['critical', 'Got worse', 'From warning to critical'],
      ['warn', 'New problem', undefined],
    ]);
    expect(new Set(items.map((i) => i.text))).toEqual(new Set(['Bike bags is spending much faster than usual']));
  });
  it('says of a problem that closed by its age how old it got, and not that it is back to normal', () => {
    const closed = (severity: 'critical' | 'info') =>
      run([event({ id: 'e', type: 'resolved', severity, details: { reason: 'expired' } })]).map(({ label }) => label);
    expect(closed('critical')).toEqual(['Closed after 7 days']);
    expect(closed('info')).toEqual(['Closed after 1 day']);
  });
  it('says "you" for the owner of a self-hosted Madison, never the internal email', () => {
    const items = run([
      event({ id: 'b', type: 'snoozed', actor: 'local-owner', details: { until: '2026-10-09T17:00:00.000Z' } }),
      event({ id: 'a', type: 'acked', actor: 'local-owner' }),
    ]);
    expect(items.map((i) => i.detail)).toEqual(['By you, until Fri 9 Oct, 19:00', 'By you']);
  });
  it('writes nothing for an account change, which belongs to the Changes list', () => {
    const change = { operation: 'UPDATE', resourceType: 'CAMPAIGN_BUDGET', resourceName: 'customers/1/campaignBudgets/7', client: null };
    expect(run([event({ type: 'change', findingId: null, details: { change } })])).toEqual([]);
  });
  it('tells a run that broke from one that could read nothing', () => {
    const items = run([
      event({
        id: 'p',
        type: 'run-failed',
        findingId: null,
        details: { run: { kind: 'hourly', status: 'parked', error: 'every source failed' } },
      }),
      event({
        id: 'f',
        type: 'run-failed',
        findingId: null,
        severity: 'critical',
        details: { run: { kind: 'daily', status: 'failed', error: 'db down' } },
      }),
    ]);
    expect(items.map((i) => [i.tone, i.label, i.text, i.detail])).toEqual([
      ['warn', 'Check skipped', 'The hourly check could not read any data, so nothing was checked', undefined],
      ['critical', 'Check failed', 'The daily check failed', 'The check stopped before it finished. The next one runs as planned.'],
    ]);
  });
  it('drops events of findings outside the loaded set', () => {
    expect(run([event({ findingId: 'other' })])).toEqual([]);
  });
});
