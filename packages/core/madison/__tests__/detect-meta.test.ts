import { describe, expect, it } from 'vitest';
import { madisonAccount } from '../config';
import { changeOrigin } from '../classify-change';
import { runDetectors } from '../detectors';
import { detectStatusFlip } from '../detectors/detect-status-flip';
import { context, statusEvent } from './fixtures';

const META = madisonAccount('act_1234567890');
const metaContext = (overrides: Parameters<typeof context>[0] = {}) => context({ config: META, ...overrides });

describe('status-flip on Meta', () => {
  const flip = ({ from = 'ACTIVE', to, staff = [] }: { from?: string; to: string; staff?: string[] }) =>
    detectStatusFlip
      .detect(
        { 'status-events': [statusEvent({ previousStatus: from, status: to })] },
        metaContext({ recentStaffChangedCampaignIds: staff }),
      )
      .map((f) => [f.evidence.to, f.severity]);

  it('is critical when the effective status turns DISAPPROVED, WITH_ISSUES or PENDING_BILLING_INFO, even after a staff edit', () => {
    expect(flip({ to: 'DISAPPROVED' })).toEqual([['DISAPPROVED', 'critical']]);
    expect(flip({ to: 'WITH_ISSUES', staff: ['c1'] })).toEqual([['WITH_ISSUES', 'critical']]);
    expect(flip({ to: 'PENDING_BILLING_INFO' })).toEqual([['PENDING_BILLING_INFO', 'critical']]);
  });

  it('warns on a pause nobody on staff made, and is info for a review, a recovery or a staff pause', () => {
    expect(flip({ to: 'ADSET_PAUSED' })).toEqual([['ADSET_PAUSED', 'warn']]);
    expect(flip({ to: 'PAUSED' })).toEqual([['PAUSED', 'warn']]);
    expect(flip({ to: 'PAUSED', staff: ['c1'] })).toEqual([['PAUSED', 'info']]);
    expect(flip({ to: 'PENDING_REVIEW' })).toEqual([['PENDING_REVIEW', 'info']]);
    expect(flip({ from: 'WITH_ISSUES', to: 'ACTIVE' })).toEqual([['ACTIVE', 'info']]);
  });

  it("names Meta's effective status in the title", () => {
    const [finding] = detectStatusFlip.detect({ 'status-events': [statusEvent({ status: 'WITH_ISSUES' })] }, metaContext());
    expect(finding.title).toBe('Brand effective status went ACTIVE → WITH_ISSUES');
  });
});

describe('runDetectors on Meta', () => {
  it('runs only the checks the account names: no budget-limited, no ad strength, no search terms', () => {
    const daily = runDetectors({ kind: 'daily', inputs: {}, context: metaContext() });
    expect([...daily.ran, ...daily.skipped].sort()).toEqual(['conversion-health', 'cpc-drift', 'frequency']);
    const weekly = runDetectors({ kind: 'weekly', inputs: {}, context: metaContext() });
    expect([...weekly.ran, ...weekly.skipped]).toEqual([]);
  });
});

describe('changeOrigin on Meta', () => {
  it('reads a change Meta made itself as the platform, and one made through a tool by a person as staff', () => {
    expect(changeOrigin({ actor: 'Meta', client: null })).toBe('platform');
    expect(changeOrigin({ actor: 'Ana Example', client: 'Social Media Connector' })).toBe('staff');
  });
});
