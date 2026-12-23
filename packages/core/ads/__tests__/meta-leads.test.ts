import { describe, expect, it } from 'vitest';
import { META_LEAD_TIERS, sumLeads } from '../meta-leads';

describe('sumLeads', () => {
  it('is 0 with no actions or no lead in them', () => {
    expect(sumLeads(undefined)).toBe(0);
    expect(sumLeads(null)).toBe(0);
    expect(sumLeads({})).toBe(0);
    expect(sumLeads({ link_click: 12, post_engagement: 4 })).toBe(0);
  });

  it('takes the standard `lead` key alone when it is there', () => {
    expect(sumLeads({ lead: 5, 'onsite_conversion.lead_grouped': 5 })).toBe(5);
  });

  it('sums the instant-form and pixel keys when `lead` is absent', () => {
    expect(sumLeads({ 'onsite_conversion.lead_grouped': 3, 'offsite_conversion.fb_pixel_lead': 2 })).toBe(5);
  });

  it('falls back to the older component keys', () => {
    expect(sumLeads({ 'leadgen.other': 4 })).toBe(4);
    expect(sumLeads({ 'onsite_conversion.lead': 2, 'leadgen.other': 1 })).toBe(3);
  });

  it('reads a count that Meta sends as a string, and skips one that is no number', () => {
    expect(sumLeads({ lead: '7' })).toBe(7);
    expect(sumLeads({ lead: 'many', 'onsite_conversion.lead_grouped': 2 })).toBe(2);
  });

  it('counts with the tiers it is given: a sign-up first, once across its duplicate keys', () => {
    const signupsFirst = [['complete_registration'], ...META_LEAD_TIERS];
    const actions = { complete_registration: 3, 'offsite_conversion.fb_pixel_complete_registration': 3, lead: 2 };
    expect(sumLeads(actions, signupsFirst)).toBe(3);
    expect(sumLeads(actions)).toBe(2);
    expect(sumLeads({ lead: 2 }, signupsFirst)).toBe(2);
  });
});
