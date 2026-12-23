import { describe, expect, it } from 'vitest';
import { accountsNeedAttention, needsAttention, settingsNeedAttention, type AdsConnection, type SetupStatus } from '../setup/contract';

const ad = (over: Partial<AdsConnection> = {}): AdsConnection => ({
  platform: 'google',
  state: 'connected',
  customerId: '1',
  name: null,
  adAccountName: null,
  issues: [],
  ...over,
});
const steps = (over: Partial<SetupStatus> = {}) => ({
  claude: { state: 'ok' as const, setup: 'docker' as const, kind: 'api_key' as const, setting: null },
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected' as const,
  ads: [ad()],
  ...over,
});

describe('which page a problem of the set-up is on', () => {
  it.each([
    ['all works', steps(), false, false],
    ['no ad account chosen', steps({ ads: [ad({ state: 'not_chosen', customerId: null })] }), false, true],
    ['a login that ended', steps({ ads: [ad(), ad({ platform: 'meta', state: 'reconnect' })] }), false, true],
    ['an issue that Zernio names', steps({ ads: [ad({ issues: ['Billing failed.'] })] }), false, true],
    ['the agent service is down', steps({ agentDown: true }), true, false],
    [
      'a refused key: the ad accounts cannot be read, and only Settings can fix it',
      steps({ zernio: 'wrong_key', ads: [ad({ state: 'unknown' })] }),
      true,
      false,
    ],
    ['no key and no ad account', steps({ zernio: 'no_key', ads: [ad({ state: 'unknown', customerId: null })] }), true, false],
    ['both', steps({ agentHasKey: false, ads: [ad({ state: 'not_found' })] }), true, true],
  ])('%s', (_name, status, settings, accounts) => {
    expect(settingsNeedAttention(status)).toBe(settings);
    expect(accountsNeedAttention(status)).toBe(accounts);
    expect(needsAttention(status)).toBe(settings || accounts);
  });
});
