import { describe, expect, it } from 'vitest';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import {
  alsoInText,
  changeNotes,
  askText,
  chipOf,
  confirmLines,
  dailyBudgetImpact,
  isDecidable,
  plainError,
  selectionNotes,
} from './staged-change-view';

const NOW = Date.parse('2026-10-13T12:00:00.000Z');
const { budget, metaBudget, metaFailed, metaEdit, campaignCreate, adSetCreate, adPause, keywords } = DEMO_AD_CHANGES;

describe('chipOf', () => {
  it('reads staged for a change with no status, as on API v1', () => {
    expect(chipOf({ change: budget, state: undefined, now: NOW })).toMatchObject({ kind: 'staged', label: 'Staged', error: null });
  });

  it('shows what the panel is doing first: queued, confirming, confirmed, discarded', () => {
    const at = (state: Parameters<typeof chipOf>[0]['state']) => chipOf({ change: budget, state, now: NOW }).label;
    expect(at({ kind: 'waiting', decision: 'approve' })).toBe('Queued');
    expect(at({ kind: 'running', decision: 'approve' })).toBe('Confirming');
    expect(at({ kind: 'done', decision: 'approve' })).toBe('Confirmed');
    expect(at({ kind: 'running', decision: 'reject' })).toBe('Discarding');
    expect(at({ kind: 'done', decision: 'reject' })).toBe('Discarded');
  });

  it('a failed decision carries its reason in plain words', () => {
    const chip = chipOf({ change: budget, state: { kind: 'failed', decision: 'approve', message: 'Request failed (409)' }, now: NOW });
    expect(chip).toMatchObject({ kind: 'failed', variant: 'danger' });
    expect(chip.error).toBe('The object changed since Madison staged this. Ask Madison to stage it again.');
  });

  it("reads Zernio's v2 status: failed with its message, confirming, confirmed", () => {
    expect(chipOf({ change: metaFailed, state: undefined, now: NOW })).toMatchObject({
      kind: 'failed',
      error: 'Meta refused the budget: an ad set with a cost cap needs at least $5.00 a day.',
    });
    expect(chipOf({ change: { ...budget, status: 'confirming' }, state: undefined, now: NOW }).kind).toBe('confirming');
    expect(chipOf({ change: { ...budget, status: 'CONFIRMED' }, state: undefined, now: NOW }).kind).toBe('confirmed');
  });

  it('says expired by status or once its expiry has passed, and approval needed when the status asks for it', () => {
    expect(chipOf({ change: metaEdit, state: undefined, now: NOW }).label).toBe('Expired');
    expect(chipOf({ change: { ...budget, expiresAt: '2026-10-20T00:00:00.000Z' }, state: undefined, now: NOW }).kind).toBe('staged');
    expect(chipOf({ change: { ...budget, status: 'expired' }, state: undefined, now: NOW }).kind).toBe('expired');
    expect(chipOf({ change: { ...budget, status: 'pending_approval' }, state: undefined, now: NOW }).label).toBe('Needs approval');
  });
});

describe('isDecidable', () => {
  it('only a change that waits can be confirmed or discarded', () => {
    expect(isDecidable({ change: budget, now: NOW })).toBe(true);
    expect(isDecidable({ change: { ...budget, status: 'staged' }, now: NOW })).toBe(true);
    expect(isDecidable({ change: { ...budget, status: 'approval_needed' }, now: NOW })).toBe(true);
    expect(isDecidable({ change: metaFailed, now: NOW })).toBe(false);
    expect(isDecidable({ change: metaEdit, now: NOW })).toBe(false);
    expect(isDecidable({ change: { ...budget, status: 'confirming' }, now: NOW })).toBe(false);
  });
});

describe('plainError', () => {
  it("keeps Zernio's own words, which name the field and the limit", () => {
    expect(plainError('Budget below the minimum of $1.00')).toBe('Budget below the minimum of $1.00');
  });

  it('puts a bare status, an empty message and a lost connection in words', () => {
    expect(plainError('Request failed (404)')).toBe('This change is gone. Someone may have decided it already.');
    expect(plainError('Request failed (502)')).toBe('Zernio did not answer. Check the ad account before you try again.');
    expect(plainError('Request failed (503)')).toBe('Madison is busy. Try again in a minute.');
    expect(plainError('Request failed (418)')).toBe(
      'The change was refused, and no reason was given. Check the ad account before you try again.',
    );
    expect(plainError('  ')).toMatch(/^The change failed, and no reason was given/);
    expect(plainError('TypeError: Failed to fetch')).toMatch(/^The connection dropped/);
  });
});

describe('dailyBudgetImpact', () => {
  it('one line per currency: new budgets and raises add, cuts take away', () => {
    expect(dailyBudgetImpact([budget, campaignCreate, adSetCreate])).toEqual({
      lines: ['Daily budget: +€45.00 a day (EUR)', 'Daily budget: +$30.00 a day (USD)'],
      notes: [],
    });
  });

  it('never sums a budget whose value before is unknown, and says so', () => {
    expect(dailyBudgetImpact([metaBudget])).toEqual({
      lines: [],
      notes: ['1 daily budget has no known value before: not in the sum.'],
    });
  });

  it('a cut reads as minus', () => {
    expect(dailyBudgetImpact([{ ...metaFailed, status: null }]).lines).toEqual(['Daily budget: −$7.00 a day (USD)']);
  });

  it('nothing for changes that move no budget', () => {
    expect(dailyBudgetImpact([adPause, keywords])).toEqual({ lines: [], notes: [] });
  });
});

describe('askText', () => {
  it('names the change, its object and where it is, and leaves room for the request', () => {
    expect(askText({ change: budget, title: 'Update campaign' })).toBe(
      'Please change the staged change "Update campaign" on the campaign "Search - Brand" (Google Ads, Acme Search) before I confirm it: ',
    );
  });
});

describe('confirmLines', () => {
  it('makes each part of a confirm text a sentence of its own', () => {
    expect(
      confirmLines([
        'Edits 1 campaign.',
        'Daily budget: +€45.00 a day (EUR)',
        ' ',
        '1 daily budget has no known value before: not in the sum.',
      ]),
    ).toEqual(['Edits 1 campaign.', 'Daily budget: +€45.00 a day (EUR).', '1 daily budget has no known value before: not in the sum.']);
  });
});

describe('selectionNotes', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const { budget, metaEdit, metaFailed, unread } = DEMO_AD_CHANGES;
  const notesOf = (picked = [budget], decided = (_change: unknown) => false) =>
    selectionNotes({ inView: [budget, metaEdit, metaFailed, unread], selectable: [budget, unread], picked, now, decided });

  it('says why changes in view are out of the count, and why one is not ticked: the numbers add up', () => {
    expect(notesOf()).toEqual([
      '2 cannot be decided here: 1 expired, 1 failed.',
      '1 not ticked: Zernio did not give its values. It cannot be confirmed now.',
    ]);
  });

  it('says nothing of an unread change once it is ticked, and counts a change this panel just decided', () => {
    expect(notesOf([budget, unread], (change) => change === metaFailed)).toEqual([
      '2 cannot be decided here: 1 expired, 1 decided just now.',
    ]);
  });

  it('says nothing when every change in view is open and ticked', () => {
    expect(selectionNotes({ inView: [budget], selectable: [budget], picked: [budget], now, decided: () => false })).toEqual([]);
  });
});

describe('a Google bid strategy that is not certain', () => {
  const said = 'The bid strategy in use is not certain: Zernio has two different values for it.';
  const line = { field: 'strategy in use', before: null, after: said, beforeAvailable: false };
  it('is a warning, beside the other chats; a strategy that is known is a value', () => {
    expect(changeNotes({ alsoIn: ['A'], diff: [line] })).toEqual([expect.stringContaining('“A”'), said]);
    expect(changeNotes({ diff: [{ ...line, before: 'TARGET_IMPRESSION_SHARE', beforeAvailable: true }] })).toEqual([]);
  });
});

describe('two chats on one campaign', () => {
  it('names the other chats, and says nothing when there is none', () => {
    expect(alsoInText({})).toBeNull();
    expect(alsoInText({ alsoIn: ['Budgets of May'] })).toBe('Another chat also has a change for this campaign: “Budgets of May”.');
    expect(alsoInText({ alsoIn: ['A', 'B'] })).toBe('Other chats also have changes for this campaign: “A”, “B”.');
    expect(alsoInText({ alsoIn: ['A', 'B', 'C', 'D', 'E'] })).toMatch(/: “A”, “B”, “C”, and 2 more\.$/);
  });
});
