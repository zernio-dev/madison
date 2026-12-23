import { describe, expect, it } from 'vitest';
import type { MadisonConfig } from '@madison/core/madison/config';
import { watchedAccounts } from './watched-accounts';

const placeholder = (platform: 'google' | 'meta', customerId: string) => ({ platform, customerId, enabled: false }) as MadisonConfig;
const PLACEHOLDERS = [placeholder('google', '0000000000'), placeholder('meta', 'act_0000000000')];

describe('watchedAccounts', () => {
  it('shows no account on a new install: the placeholders stand for none', () => {
    expect(watchedAccounts({ accounts: PLACEHOLDERS, chosen: [] })).toEqual([]);
    expect(watchedAccounts({ accounts: PLACEHOLDERS, chosen: undefined })).toEqual([]);
  });
  it('shows the accounts of the settings, also one that is switched off, and only those', () => {
    const accounts = [
      { ...placeholder('google', '1234567890'), currency: 'EUR', timeZone: 'Europe/Madrid', enabled: false },
      placeholder('meta', 'act_0000000000'),
    ];
    expect(watchedAccounts({ accounts, chosen: [{ customerId: '1234567890' }] })).toEqual([
      { platform: 'google', customerId: '1234567890', currency: 'EUR', timeZone: 'Europe/Madrid' },
    ]);
  });
});
