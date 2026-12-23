import { describe, expect, it } from 'vitest';
import { auditStateOf } from '../feed/list-keyword-audits';

const NOW = new Date('2026-10-13T06:40:00Z');

describe('auditStateOf', () => {
  it('reads the state off the job row, and keeps a reviewed audit reviewed once the job row is pruned', () => {
    expect(auditStateOf({ audit: { reviewedAt: null }, job: null })).toBe('not-asked');
    expect(auditStateOf({ audit: { reviewedAt: null }, job: { status: 'not-accepted' } })).toBe('not-asked');
    expect(auditStateOf({ audit: { reviewedAt: null }, job: { status: 'requested' } })).toBe('waiting');
    expect(auditStateOf({ audit: { reviewedAt: null }, job: { status: 'failed' } })).toBe('failed');
    expect(auditStateOf({ audit: { reviewedAt: null }, job: { status: 'invalid-result' } })).toBe('failed');
    expect(auditStateOf({ audit: { reviewedAt: NOW }, job: { status: 'succeeded' } })).toBe('reviewed');
    expect(auditStateOf({ audit: { reviewedAt: NOW }, job: null })).toBe('reviewed');
  });
});
