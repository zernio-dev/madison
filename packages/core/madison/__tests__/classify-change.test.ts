import { describe, expect, it } from 'vitest';
import { changeOrigin, classifyChange, staffEmailDomains } from '../classify-change';
import { madisonConfig } from '../config';

// A staff domain of the test company's allowedEmails (test-company.ts).
const STAFF = `ana${staffEmailDomains()[0]}`;

describe('classifyChange', () => {
  it('warns on a change that moves spend and informs on the rest', () => {
    expect(classifyChange({ resourceType: 'CAMPAIGN_BUDGET', changedFields: ['amount_micros'], config: madisonConfig() })).toBe('warn');
    expect(classifyChange({ resourceType: 'CAMPAIGN', changedFields: ['target_cpa.target_cpa_micros'], config: madisonConfig() })).toBe(
      'warn',
    );
    expect(classifyChange({ resourceType: 'AD_GROUP_AD', changedFields: ['status'], config: madisonConfig() })).toBe('info');
  });
});

describe('changeOrigin', () => {
  it('is staff for an actor at the staff domain, whatever client, and for the clients a person drives', () => {
    expect(changeOrigin({ actor: STAFF, client: 'GOOGLE_ADS_RECOMMENDATIONS' })).toBe('staff');
    expect(changeOrigin({ actor: 'agency@example.com', client: 'GOOGLE_ADS_WEB_CLIENT' })).toBe('staff');
    expect(changeOrigin({ actor: null, client: 'GOOGLE_ADS_EDITOR' })).toBe('staff');
    expect(changeOrigin({ actor: 'agency@example.com', client: 'SOMETHING_NEW' })).toBe('staff');
  });
  it('is google for the clients Google drives on its own and for a change without an actor', () => {
    expect(changeOrigin({ actor: 'agency@example.com', client: 'GOOGLE_ADS_AUTOMATED_RULE' })).toBe('platform');
    expect(changeOrigin({ actor: null, client: 'INTERNAL_TOOL' })).toBe('platform');
    expect(changeOrigin({ actor: null, client: null })).toBe('platform');
    expect(changeOrigin({ actor: null, client: 'SOMETHING_NEW' })).toBe('platform');
  });
  it('reads an imported export row by how it names the user', () => {
    expect(changeOrigin({ actor: 'Recommendations Auto-Apply', client: 'CHANGE_HISTORY_REPORT' })).toBe('platform');
    expect(changeOrigin({ actor: 'Automated rule', client: 'CHANGE_HISTORY_REPORT' })).toBe('platform');
    expect(changeOrigin({ actor: 'Google Ads', client: 'CHANGE_HISTORY_REPORT' })).toBe('platform');
    expect(changeOrigin({ actor: STAFF, client: 'CHANGE_HISTORY_REPORT' })).toBe('staff');
    expect(changeOrigin({ actor: null, client: 'CHANGE_HISTORY_REPORT' })).toBe('staff');
  });
});
