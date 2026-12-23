import { describe, expect, it } from 'vitest';
import { madisonAccounts, madisonConfig, madisonAccount, madisonAccountsOf } from '../config';

describe('Madison accounts', () => {
  it('watches the Google account first, then the Meta ad account', () => {
    expect(madisonAccounts().map((account) => [account.platform, account.customerId])).toEqual([
      ['google', '1234567890'],
      ['meta', 'act_1234567890'],
    ]);
    expect(madisonAccounts()[0]).toBe(madisonConfig());
  });

  it('judges no account on a predicted return', () => {
    for (const account of madisonAccounts()) {
      expect(account).not.toHaveProperty('target');
      expect(account).not.toHaveProperty('firstYearValueAction');
      expect(account.checks).not.toHaveProperty('return-drift');
    }
  });

  it('runs only the generic checks on Meta', () => {
    const meta = madisonAccount('act_1234567890');
    expect(meta.enabledChecks).not.toContain('budget-limited');
    expect(meta.enabledChecks).toContain('frequency');
    expect(meta.checks.frequency).toEqual({ max: 2.5, channelTypes: null });
    expect(madisonConfig().enabledChecks).toBeNull();
  });

  it('reads an absent account as Google and refuses one it does not watch', () => {
    expect(madisonAccount(undefined)).toBe(madisonConfig());
    expect(() => madisonAccount('123')).toThrow(/no ad account 123/);
    expect(madisonAccountsOf('meta').map((account) => account.customerId)).toEqual(['act_1234567890']);
    expect(madisonAccountsOf(null)).toHaveLength(2);
  });
});
