import { describe, expect, it } from 'vitest';
import { changeFields } from '@/components/ads/changes/change-fields';
import type { StagedAdChange } from './ad-change-tree';
import { createPreviewOf } from './create-preview';
import { DEMO_AD_CHANGES } from './demo-ad-changes';

const preview = (change: StagedAdChange) =>
  createPreviewOf({
    change,
    fields: changeFields({
      diff: change.diff,
      context: { platform: change.platform, currency: change.adAccountCurrency ?? null, creates: change.creates },
    }).fields,
  });

describe('createPreviewOf', () => {
  it('is only for a change that creates an object at a level', () => {
    expect(preview(DEMO_AD_CHANGES.budget)).toBeNull();
    expect(preview(DEMO_AD_CHANGES.keywords)).toBeNull();
    expect(preview(DEMO_AD_CHANGES.sitelinks)).toBeNull();
  });

  it('a new campaign: name, kind, then what staff check first; the rest apart', () => {
    const card = preview(DEMO_AD_CHANGES.campaignCreate);
    expect(card).toMatchObject({ word: 'Campaign', name: 'Search - Quotes', where: null });
    expect(card?.rows.map(({ label }) => label)).toEqual(['Type', 'Budget', 'Status', 'Bidding', 'Locations']);
    expect(card?.rest.map(({ label }) => label)).toEqual(['Target CPA', 'Location match']);
  });

  it('names the parent that exists', () => {
    expect(preview(DEMO_AD_CHANGES.adSetCreate)?.where).toBe('In Prospecting');
  });

  it('never gives the status of another object as its own', () => {
    const paused = (field: string) => ({ field, before: null, after: 'PAUSED', beforeAvailable: false });
    const rows = (...fields: string[]) =>
      preview({ ...DEMO_AD_CHANGES.adSetCreate, diff: fields.map(paused) })?.rows.map(({ label, value }) => `${label}: ${value}`);
    expect(rows('campaign.status')).toEqual(['Campaign, status: Paused']);
    expect(rows('campaignStatus', 'adSetStatus')).toEqual(['Status: Paused', 'Campaign status: Paused']);
    expect(rows('status')).toEqual(['Status: Paused']);
  });

  it('a list is one line only when the line says all of it', () => {
    const value = (label: string, field: string, after: unknown) =>
      preview({ ...DEMO_AD_CHANGES.campaignCreate, diff: [{ field, before: null, after, beforeAvailable: false }] })?.rows.find(
        (row) => row.label === label,
      )?.value;
    expect(value('Locations', 'countries', ['ES', 'FR', 'DE', 'IT'])).toBe('Spain, France, Germany, Italy');
    expect(value('Locations', 'countries', ['ES', 'FR', 'DE', 'IT', 'PT'])).toMatchObject({ kind: 'list', items: { length: 5 } });
    expect(value('Locations', 'locations', [{ key: '1', name: 'Madrid', radius: 25 }])).toMatchObject({
      kind: 'list',
      items: [{ text: 'Madrid (key 1)', detail: 'Radius: 25' }],
    });
  });

  it('an age that the row does not show stays with the other values', () => {
    const ages = ['targeting.ageMin', 'ageMin', 'ageMax'].map((field, at) => ({
      field,
      before: null,
      after: 20 + at,
      beforeAvailable: false,
    }));
    const card = preview({ ...DEMO_AD_CHANGES.adSetCreate, diff: ages });
    expect(card?.rows.find(({ label }) => label === 'Ages')?.value).toBe('20 to 22');
    expect(card?.rest.map(({ key }) => key)).toEqual(['ageMin']);
  });

  it('shows the name in the request too when Zernio gives another one', () => {
    const named = (after: string) =>
      preview({
        ...DEMO_AD_CHANGES.campaignCreate,
        targetName: 'Search - Quotes',
        diff: [{ field: 'name', before: null, after, beforeAvailable: false }],
      });
    expect(named('Search - Quotes')).toMatchObject({ rows: [], rest: [] });
    // In the card itself: under "other values" nobody sees that the two differ.
    expect(named('Another name')).toMatchObject({
      name: 'Search - Quotes',
      rows: [{ label: 'Name in the request', value: 'Another name' }],
      rest: [],
    });
  });

  it('a campaign a new ad makes with itself is not named as where the ad goes', () => {
    expect(preview(DEMO_AD_CHANGES.searchAd)?.where).toBeNull();
    expect(preview(DEMO_AD_CHANGES.metaAds)?.where).toBe('In Founders');
  });
});
