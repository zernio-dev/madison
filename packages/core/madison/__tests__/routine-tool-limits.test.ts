import { describe, expect, it } from 'vitest';
import { inputProblem } from '../../../chat-tools/src/agent-actions.ts';
import { madisonCustomerIds } from '../config';
import { chatRoutineDraftSchema } from '../chat/routine-draft';

const daily = { every: 'day', hour: 9, timeZone: 'UTC' };
const draft = { name: 'Weekly CPA', prompt: 'Report CPA' };
const customerId = madisonCustomerIds()[0]!;
const other = madisonCustomerIds()[1]!;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const campaign = { customerId, campaignId: '1', name: 'Brand' };

/** The tool's own check and the app's say the same, so the app refuses no call after a person allowed it on its card. */
describe('the checks of create_routine before its card, and the ones of the app', () => {
  it.each([
    ['a plain draft', draft],
    ['a name of 80', { ...draft, name: 'n'.repeat(80) }],
    ['a name of 81', { ...draft, name: 'n'.repeat(81) }],
    ['an empty name', { ...draft, name: ' ' }],
    ['an empty prompt', { ...draft, prompt: ' ' }],
    ['a prompt of 50,000', { ...draft, prompt: 'p'.repeat(50_000) }],
    ['a prompt of 50,001', { ...draft, prompt: 'p'.repeat(50_001) }],
    ['a daily schedule', { ...draft, schedule: daily }],
    ['a daily schedule with days', { ...draft, schedule: { ...daily, weekdays: [1] } }],
    ['a weekly schedule', { ...draft, schedule: { ...daily, every: 'week', weekdays: [1, 3] } }],
    ['a weekly schedule with no days', { ...draft, schedule: { ...daily, every: 'week' } }],
    ['a weekly schedule with an empty list of days', { ...draft, schedule: { ...daily, every: 'week', weekdays: [] } }],
    ['no time zone', { ...draft, schedule: { ...daily, timeZone: '' } }],
    ['days as text', { ...draft, scope: { dates: { from: 'last Monday', to: '2026-12-01' } } }],
    ['two days', { ...draft, scope: { dates: { from: '2026-11-01', to: '2026-12-01' } } }],
    ['200 campaigns', { ...draft, scope: { campaigns: Array(200).fill(campaign) } }],
    ['201 campaigns', { ...draft, scope: { campaigns: Array(201).fill(campaign) } }],
    ['a campaign with no id', { ...draft, scope: { campaigns: [{ ...campaign, campaignId: '' }] } }],
    ['a day that does not exist', { ...draft, scope: { dates: { from: '2026-02-20', to: '2026-02-31' } } }],
    ['a range that ends before it starts', { ...draft, scope: { dates: { from: '2026-12-01', to: '2026-11-01' } } }],
    ['a range of 365 days', { ...draft, scope: { dates: { from: '2025-01-01', to: '2025-12-31' } } }],
    ['a range of 366 days', { ...draft, scope: { dates: { from: '2025-01-01', to: '2026-01-01' } } }],
    ['a range that ends tomorrow', { ...draft, scope: { dates: { from: inDays(0), to: inDays(1) } } }],
    ['a range that ends in two days', { ...draft, scope: { dates: { from: inDays(0), to: inDays(2) } } }],
    ['an unknown time zone', { ...draft, schedule: { ...daily, timeZone: 'Mars/Base' } }],
    ['a campaign of another account', { ...draft, scope: { accounts: [other], campaigns: [campaign] } }],
    ['a campaign of the account', { ...draft, scope: { accounts: [customerId], campaigns: [campaign] } }],
    ['11 accounts', { ...draft, scope: { accounts: Array(11).fill(customerId) } }],
  ])('%s', (_name, input) => {
    expect(inputProblem('create_routine', input) === null).toBe(chatRoutineDraftSchema.safeParse(input).success);
  });
});
