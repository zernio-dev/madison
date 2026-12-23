/** The settings the tests of core, the scheduler and the web app run with: a made-up company. Its workspace has the id `zernio`, as the rows of the tests. */
const TEST_COMPANY = {
  workspace: {
    id: 'zernio',
    name: 'Acme',
  },
  accounts: [
    {
      platform: 'google',
      customerId: '1234567890',
      socialAccountId: '65f000000000000000000a01',
      profileId: '65f000000000000000000a00',
      currency: 'EUR',
      timeZone: 'Europe/Berlin',
      knownCompetitors: ['Contoso Cycles', 'Fabrikam Bikes'],
      competitorAdGroupPattern: String.raw`^rival:\s*(.+?)\s*\[[^\]]+\]$`,
      checks: {
        'off-brand': {
          words: ['free', 'jobs', 'repair manual'],
        },
      },
    },
    {
      platform: 'meta',
      customerId: 'act_1234567890',
      socialAccountId: '65f000000000000000000a02',
      profileId: '65f000000000000000000a00',
      currency: 'EUR',
      timeZone: 'America/New_York',
      leadActions: [['purchase'], ['lead']],
    },
  ],
  allowedEmails: ['@acme.example.com'],
  searchIntents: {
    instructions: 'The company sells messaging APIs to developers. What does the person searching this want?',
    products: [
      { key: 'sms', label: 'SMS', pitch: 'Sending SMS through an API.' },
      { key: 'voice', label: 'Voice calls', pitch: 'Phone calls through an API.' },
    ],
  },
};

/** For `test.env` of a vitest config: what `MADISON_COMPANY_CONFIG` holds in a real install. */
export const TEST_ENV = { MADISON_COMPANY_CONFIG: JSON.stringify(TEST_COMPANY) };
