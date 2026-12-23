import { describe, expect, it } from 'vitest';
import { reviewStateOf } from '../jobs/review-state';
import type { AgentJobRow } from '../types';

const NOW = new Date('2026-10-14T10:00:00Z');
const subject = { findingIds: ['f1', 'f2'], updatedAt: new Date('2026-10-14T08:00:00Z') };
const job = (overrides: Partial<AgentJobRow> = {}) =>
  ({
    id: 'j1',
    status: 'requested',
    params: { findingIds: 'f2' },
    requestedAt: new Date('2026-10-14T09:50:00Z'),
    finishedAt: null,
    outcome: null,
    ...overrides,
  }) as AgentJobRow;

describe('reviewStateOf', () => {
  it('is running while the newest overlapping job waits for madison-agentd', () => {
    expect(reviewStateOf({ subject, jobs: [job()], now: NOW })).toEqual({ status: 'running', error: null, finishedAt: null });
  });
  it('is failed with the reason once agentd refused or the result did not fit, while nothing newer was written', () => {
    expect(
      reviewStateOf({
        subject,
        jobs: [
          job({ status: 'not-accepted', outcome: { stored: 0, items: 0, skipped: 0, error: 'madison-agentd refused the job (HTTP 500)' } }),
        ],
        now: NOW,
      }),
    ).toEqual({
      status: 'failed',
      error: 'The agent did not take the job, so it never ran. Later checks run as planned.',
      finishedAt: null,
    });
    expect(reviewStateOf({ subject, jobs: [job({ status: 'failed' })], now: NOW })?.status).toBe('failed');
    expect(
      reviewStateOf({ subject: { ...subject, updatedAt: new Date('2026-10-14T09:55:00Z') }, jobs: [job({ status: 'failed' })], now: NOW }),
    ).toBeNull();
  });
  it('says a review came back for half an hour, whether or not it rewrote the subject', () => {
    const done = job({ status: 'succeeded', finishedAt: new Date('2026-10-14T09:51:00Z') });
    expect(reviewStateOf({ subject, jobs: [done], now: NOW })).toEqual({
      status: 'done',
      error: null,
      finishedAt: '2026-10-14T09:51:00.000Z',
    });
    expect(reviewStateOf({ subject: { ...subject, updatedAt: new Date('2026-10-14T09:52:00Z') }, jobs: [done], now: NOW })?.status).toBe(
      'done',
    );
    expect(reviewStateOf({ subject, jobs: [done], now: new Date('2026-10-14T10:30:00Z') })).toBeNull();
  });
  it('leaves no state for one about other findings, or one never answered', () => {
    expect(reviewStateOf({ subject, jobs: [job({ params: { findingIds: 'f9' } })], now: NOW })).toBeNull();
    expect(reviewStateOf({ subject, jobs: [job({ requestedAt: new Date('2026-10-14T09:00:00Z') })], now: NOW })).toBeNull();
  });
  it('reads the newest job only', () => {
    expect(
      reviewStateOf({
        subject,
        jobs: [
          job({ status: 'succeeded', requestedAt: new Date('2026-10-14T09:55:00Z'), finishedAt: new Date('2026-10-14T09:56:00Z') }),
          job({ status: 'failed' }),
        ],
        now: NOW,
      })?.status,
    ).toBe('done');
  });
});
