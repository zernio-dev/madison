import { madisonConfig } from '../config';
import { accountClock } from '../schedule';
import type {
  CampaignDayEconomics,
  CampaignEconomics,
  CampaignStatusEvent,
  DetectorContext,
  ImpressionShareWeekRow,
  LiveFinding,
} from '../types';

export const NOW = new Date('2026-10-08T10:07:00Z');

export function context(overrides: Partial<DetectorContext> & { hour?: number } = {}): DetectorContext {
  const { hour, ...rest } = overrides;
  const clock = accountClock({ now: NOW, timeZone: 'UTC' });
  return { now: NOW, clock: { ...clock, hour: hour ?? clock.hour }, config: madisonConfig(), recentStaffChangedCampaignIds: [], ...rest };
}

export const statusEvent = (overrides: Partial<CampaignStatusEvent> = {}): CampaignStatusEvent => ({
  eventId: 'e1',
  at: NOW.toISOString(),
  campaignId: 'c1',
  campaignName: 'Brand',
  status: 'ELIGIBLE',
  previousStatus: 'ACTIVE',
  reasons: [],
  previousReasons: [],
  ...overrides,
});

export function liveFinding(overrides: Partial<LiveFinding> = {}): LiveFinding {
  return {
    id: 'f1',
    key: 'spend-pace:campaign:c1',
    checkKey: 'spend-pace',
    lifecycle: 'condition',
    severity: 'warn',
    state: 'open',
    firstSeenAt: new Date('2026-10-07T10:07:00Z'),
    lastSeenAt: NOW,
    occurrences: 3,
    snoozedUntil: null,
    scope: { campaignId: 'c1' },
    evidence: {},
    ...overrides,
  };
}

export function economics(daily: CampaignDayEconomics[]): CampaignEconomics {
  return { daily };
}

export function impressionShareWeek(overrides: Partial<ImpressionShareWeekRow> = {}): ImpressionShareWeekRow {
  return {
    campaignId: 'c1',
    campaignName: 'Brand',
    channelType: 'SEARCH',
    impressions: 1000,
    spend: 100,
    searchImpressionShare: 0.3,
    budgetLostShare: 0.25,
    rankLostShare: 0.45,
    ...overrides,
  };
}
