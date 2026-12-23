import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function describeWith(settings?: unknown) {
  vi.resetModules();
  if (settings !== undefined) vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify(settings));
  return (await import('../describe-search-intent')).describeSearchIntent;
}

describe('describeSearchIntent', () => {
  it('labels a product as the company names it, and the two other answers as Madison does', async () => {
    const describeSearchIntent = await describeWith();
    expect(describeSearchIntent({ intent: 'sms', intentConfidence: 0.9 })).toEqual({
      intent: 'sms',
      label: 'SMS',
      offIntent: false,
      confidence: 0.9,
    });
    expect(describeSearchIntent({ intent: 'competitor', intentConfidence: 0.8 })).toMatchObject({ label: 'Competitor', offIntent: false });
    expect(describeSearchIntent({ intent: 'off-intent', intentConfidence: 0.7 })).toMatchObject({ label: 'Off intent', offIntent: true });
  });

  it('shows the key of a product the settings do not name, or with no search intents at all', async () => {
    expect((await describeWith())({ intent: 'fax', intentConfidence: 0.9 })).toMatchObject({ label: 'fax' });
    expect((await describeWith({}))({ intent: 'sms', intentConfidence: 0.9 })).toMatchObject({ label: 'sms' });
  });

  it('is null with no answer', async () => {
    const describeSearchIntent = await describeWith();
    expect(describeSearchIntent({ intent: null, intentConfidence: null })).toBeNull();
    expect(describeSearchIntent({ intent: 'sms', intentConfidence: null })).toBeNull();
  });
});
