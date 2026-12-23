import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatDate,
  formatDateTime,
  formatAmount,
  formatDay,
  formatMoney,
  formatNumber,
  humanizeEnum,
  humanizeFieldPath,
  sentenceEnum,
} from '../format';

describe('format', () => {
  it('formats money in the account currency', () => {
    expect(formatMoney({ value: 92.4, currency: 'EUR' })).toBe('€92.40');
    expect(formatMoney({ value: 1012.5, currency: 'EUR' })).toBe('€1,013');
    expect(formatMoney({ value: 400, currency: 'EUR' })).toBe('€400');
  });
  it('formats numbers, enums and days', () => {
    expect(formatNumber(1.837)).toBe('1.8');
    expect(humanizeEnum('NOT_ELIGIBLE')).toBe('not eligible');
    expect(humanizeFieldPath('maximizeConversions.targetCpaMicros')).toBe('maximize conversions target cpa');
    expect(formatDay('2026-10-06')).toBe('Tue 6 Oct');
  });
  it('writes a Google enum as a label, keeping its acronyms', () => {
    expect(sentenceEnum('AD_GROUP_CRITERION')).toBe('Ad group criterion');
    expect(sentenceEnum('SET_TARGET_CPA')).toBe('Set target CPA');
    expect(sentenceEnum('GOOGLE_ADS_API')).toBe('Google ads API');
  });
  it('formats instants on the account clock', () => {
    expect(formatClock({ iso: '2026-10-08T17:07:56Z', timeZone: 'Europe/Madrid' })).toBe('19:07');
    expect(formatDate({ iso: '2026-10-08T22:07:56Z', timeZone: 'Europe/Madrid' })).toBe('Fri 9 Oct');
    expect(formatDateTime({ iso: '2026-10-08T17:07:56Z', timeZone: 'Europe/Madrid' })).toBe('Thu 8 Oct, 19:07');
    expect(formatDateTime({ iso: '2025-12-02T10:31:00Z', timeZone: 'Europe/Madrid', withYear: true })).toBe('Tue, 2 Dec 2025, 11:31');
  });
});

describe('formatAmount', () => {
  it('writes the number, then the currency code, with two decimals only when there are any', () => {
    expect(formatAmount({ value: 12.51, currency: 'USD' })).toBe('12.51 USD');
    expect(formatAmount({ value: 2.5, currency: 'EUR' })).toBe('2.50 EUR');
    expect(formatAmount({ value: 1180, currency: 'USD' })).toBe('1,180 USD');
    expect(formatAmount({ value: 1250.5, currency: 'GBP' })).toBe('1,250.50 GBP');
  });
});
