import { describe, expect, it } from 'vitest';
import { findGoalChangedCampaigns, touchesGoals } from '../find-goal-changed-campaigns';

const opaque = { operation: 'UPDATE', resourceType: 'CAMPAIGN' };
const report = (lines: string[]) => ({
  operation: 'CREATE',
  resourceType: null,
  report: { key: 'k', lines, campaignName: 'Generic', adGroupName: null },
});

describe('touchesGoals', () => {
  it('reads an update of a campaign that names no field and carries no values as a goal change', () => {
    expect(touchesGoals({ change: opaque })).toBe(true);
    expect(touchesGoals({ change: { ...opaque, old: {}, new: {} }, changedFields: [] })).toBe(true);
    expect(touchesGoals({ change: opaque, changedFields: ['name'] })).toBe(false);
    expect(touchesGoals({ change: { ...opaque, new: { name: 'b' } } })).toBe(false);
    expect(touchesGoals({ change: { ...opaque, resourceType: 'AD_GROUP' } })).toBe(false);
  });
  it('reads goals and conversions out of the words of an export row, not out of the names it mentions', () => {
    expect(touchesGoals({ change: report(['Campaign custom goal ‘Demo Booked’ added', 'Standard goals changed']) })).toBe(true);
    expect(touchesGoals({ change: report(['Conversion ‘Newsletter Signup’ removed']) })).toBe(true);
    expect(touchesGoals({ change: report(['Keyword ‘conversion api’ added']) })).toBe(false);
  });
});

describe('findGoalChangedCampaigns', () => {
  it("keeps each campaign's latest goal change and leaves out account-wide ones", () => {
    expect(
      findGoalChangedCampaigns([
        { campaignId: 'c1', at: new Date('2026-03-02T09:00:00Z'), change: opaque },
        { campaignId: 'c1', at: new Date('2026-03-09T15:30:00Z'), change: opaque },
        { campaignId: 'c2', at: new Date('2026-03-09T15:00:00Z'), change: { ...opaque, new: { status: 'PAUSED' } } },
        { campaignId: null, at: new Date('2026-03-02T08:59:00Z'), change: report(['Conversion goal created']) },
      ]),
    ).toEqual({ c1: '2026-03-09T15:30:00.000Z' });
  });
});
