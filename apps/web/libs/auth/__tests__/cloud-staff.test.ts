import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { cloudStaffEmails, cloudStaffZernioIds, isCloudMode, isCloudStaff } from '../cloud-staff';

const ANA_AT_ZERNIO = 'a'.repeat(24);
const CLOUD = {
  MADISON_MODE: 'cloud',
  MADISON_STAFF_EMAILS: ' Ana@Example.com, @example.com ,bob@example.com,,not-an-email ',
  MADISON_STAFF_ZERNIO_IDS: ` ${ANA_AT_ZERNIO.toUpperCase()} , short, ana@example.com`,
};

const google = (claims: Record<string, unknown> = {}, accountId = 'g-ana') => {
  const payload = { sub: 'g-ana', email: 'ana@example.com', email_verified: true, ...claims };
  return { providerId: 'google', accountId, idToken: `head.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig` };
};
const zernio = (accountId: string) => ({ providerId: 'zernio', accountId, idToken: null });

describe('the staff gate of the admin page', () => {
  it('is on only in cloud mode, never with local login', () => {
    expect(isCloudMode({ MADISON_MODE: 'cloud' })).toBe(true);
    expect(isCloudMode({})).toBe(false);
    expect(isCloudMode({ MADISON_MODE: 'Cloud' })).toBe(false);
    expect(isCloudMode({ MADISON_MODE: 'cloud', MADISON_AUTH: 'local' })).toBe(false);
  });

  it('reads whole addresses and whole ids only: a domain entry lets nobody in, and neither does the `-` of the deploy', () => {
    expect(cloudStaffEmails(CLOUD)).toEqual(['ana@example.com', 'bob@example.com']);
    expect(cloudStaffZernioIds(CLOUD)).toEqual([ANA_AT_ZERNIO]);
    expect([cloudStaffEmails({}), cloudStaffEmails({ MADISON_STAFF_EMAILS: '-' })]).toEqual([[], []]);
    expect([cloudStaffZernioIds({}), cloudStaffZernioIds({ MADISON_STAFF_ZERNIO_IDS: '-' })]).toEqual([[], []]);
  });

  it('gets both lists from the deploy, also when they are empty, so a list that is taken away closes the page', () => {
    const deploy = readFileSync(new URL('../../../../../.github/workflows/cloud-deploy.yml', import.meta.url), 'utf8');
    for (const name of ['MADISON_STAFF_EMAILS', 'MADISON_STAFF_ZERNIO_IDS'])
      expect(deploy).toContain(`WORKER_SECRET_${name}: \${{ secrets.${name} || '-' }}`);
  });

  it('lets in a Google account by its own address, in any case, and a Zernio account by its id', () => {
    expect(isCloudStaff([google()], CLOUD)).toBe(true);
    expect(isCloudStaff([google({ email: 'ANA@example.com ' })], CLOUD)).toBe(true);
    expect(isCloudStaff([zernio(ANA_AT_ZERNIO)], CLOUD)).toBe(true);
    expect(isCloudStaff([google(), zernio(ANA_AT_ZERNIO)], CLOUD)).toBe(true);
  });

  it('refuses a person with one way to log in that is not of staff, whatever the others are', () => {
    expect(isCloudStaff([google(), zernio('b'.repeat(24))], CLOUD)).toBe(false);
    expect(isCloudStaff([google({ email: 'eve@example.com' }), zernio(ANA_AT_ZERNIO)], CLOUD)).toBe(false);
    expect(isCloudStaff([google(), { ...google(), providerId: 'github' }], CLOUD)).toBe(false);
    expect(isCloudStaff([], CLOUD)).toBe(false);
  });

  it('refuses a Google account with no verified address of its own', () => {
    expect(isCloudStaff([google({ email_verified: false })], CLOUD)).toBe(false);
    expect(isCloudStaff([google({ email_verified: 'true' })], CLOUD)).toBe(false);
    expect(isCloudStaff([google({ email: null })], CLOUD)).toBe(false);
    expect(isCloudStaff([google({}, 'g-another')], CLOUD)).toBe(false);
    for (const idToken of [null, '', 'head', 'head.not-json.sig', `head.${Buffer.from('null').toString('base64url')}.sig`])
      expect(isCloudStaff([{ providerId: 'google', accountId: 'g-ana', idToken }], CLOUD)).toBe(false);
  });

  it('refuses everybody with empty lists, and on every self-hosted install', () => {
    expect(isCloudStaff([google()], { MADISON_MODE: 'cloud' })).toBe(false);
    expect(isCloudStaff([google({ email: '' })], { MADISON_MODE: 'cloud' })).toBe(false);
    expect(isCloudStaff([google()], { ...CLOUD, MADISON_MODE: undefined })).toBe(false);
    expect(isCloudStaff([google()], { ...CLOUD, MADISON_AUTH: 'local' })).toBe(false);
  });
});
