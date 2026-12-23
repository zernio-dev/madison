import { describe, expect, it } from 'vitest';
import { CHECKS_BY_KIND, runDetectors } from '../detectors';
import { context } from './fixtures';

describe('runDetectors', () => {
  it('groups the checks by sweep kind', () => {
    expect(CHECKS_BY_KIND).toEqual({
      hourly: ['zero-delivery', 'cpc-blowout', 'spend-pace', 'status-flip', 'user-rule'],
      daily: ['cpc-drift', 'conversion-health', 'frequency', 'budget-limited', 'term-cpc-outlier'],
      weekly: ['search-term-waste', 'keyword-waste', 'negative-conflict', 'off-brand'],
    });
  });
  it('runs only the detectors whose sources arrived and reports the rest skipped', () => {
    const result = runDetectors({ kind: 'hourly', inputs: { 'status-events': [], 'change-events': [] }, context: context() });
    expect(result.ran).toEqual(['status-flip']);
    expect(result.skipped).toEqual(['zero-delivery', 'cpc-blowout', 'spend-pace', 'user-rule']);
    expect(result.findings).toEqual([]);
  });
  it("runs a person's rules on an account whose settings name other checks", () => {
    const base = context();
    const result = runDetectors({
      kind: 'hourly',
      inputs: { 'status-events': [], 'user-rules': [] },
      context: { ...base, config: { ...base.config, ruleChecks: [], enabledChecks: ['spend-pace'] } },
    });
    expect(result.ran).toEqual(['user-rule']);
  });
});
