import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MADISON_CHECK_KEYS } from '../../db/schema/madison-findings';
import { MADISON_COMPETITOR_INTENT, MADISON_OFF_INTENT } from '../../db/schema/madison-search-intents';

const EXAMPLE_DIR = fileURLToPath(new URL('../../../../examples/company', import.meta.url));
const GOOGLE = {
  platform: 'google',
  customerId: '1234567890',
  socialAccountId: 'a1',
  profileId: 'p1',
  currency: 'USD',
  timeZone: 'America/New_York',
};
const META = { ...GOOGLE, platform: 'meta', customerId: 'act_99', socialAccountId: 'a2' };
const WIDGETS = { key: 'widgets', label: 'Widgets', pitch: 'Widgets for a workshop.' };

let folder: string;

/** A fresh process: the settings are read once, when the modules load. Stub the env first. */
async function load() {
  vi.resetModules();
  const [company, config, schedule, workspaces, helpers] = await Promise.all([
    import('../company-config'),
    import('../config'),
    import('../schedule'),
    import('../workspaces'),
    import('../active-workspace'),
  ]);
  const nextRuns = await import('../setup/next-runs');
  const { parseCompanyConfig } = await import('../company-schema');
  return { ...nextRuns, parseCompanyConfig, ...company, ...config, ...schedule, ...workspaces, ...helpers };
}

const asJson = (settings: unknown) => {
  vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify(settings));
  return load();
};

const asFile = (text: string) => {
  writeFileSync(join(folder, 'madison.yaml'), text);
  vi.stubEnv('MADISON_COMPANY_DIR', folder);
  return load();
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'madison-company-'));
  // Out of the clone, so a `company/` folder someone keeps in it does not answer for "no file".
  vi.spyOn(process, 'cwd').mockReturnValue(folder);
  vi.stubEnv('MADISON_COMPANY_DIR', '');
  vi.stubEnv('MADISON_COMPANY_CONFIG', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

describe('with no file and no variable', () => {
  it('starts: the default workspace and crons, two accounts that are off and stand for none, and nobody on the list', async () => {
    const madison = await load();
    expect(madison.activeWorkspaceId()).toBe('madison');
    expect(madison.madisonWorkspaces()).toEqual([{ id: 'madison', name: 'madison', accounts: madison.madisonAccounts() }]);
    expect(madison.madisonAccounts().map(({ platform, customerId, enabled }) => [platform, customerId, enabled])).toEqual([
      ['google', '0000000000', false],
      ['meta', 'act_0000000000', false],
    ]);
    for (const account of madison.madisonAccounts()) {
      expect(account).toMatchObject({
        workspaceId: 'madison',
        socialAccountId: '0'.repeat(24),
        profileId: '0'.repeat(24),
        knownCompetitors: [],
      });
      expect(account).not.toHaveProperty('proposals');
    }
    expect(madison.SWEEP_CRONS).toEqual({ hourly: '7 * * * *', daily: '20 6 * * *', weekly: '40 6 * * 1' });
    expect(madison.ROUTINE_CRON).toBe('* * * * *');
    expect(madison.SCHEDULE_TIME_ZONE).toBe('UTC');
    expect(madison.companyConfig()).not.toHaveProperty('accounts');
    expect(madison.companyConfig()).not.toHaveProperty('allowedEmails');
  });
});

describe('an empty list of accounts', () => {
  it('means no ad account, in any workspace: the same two placeholders that are off, as with no list', async () => {
    const madison = await asJson({ workspace: { id: 'acme' }, accounts: [] });
    expect(madison.madisonAccounts().map(({ platform, workspaceId, enabled }) => [platform, workspaceId, enabled])).toEqual([
      ['google', 'acme', false],
      ['meta', 'acme', false],
    ]);
    expect(madison.madisonConfig()).toBe(madison.madisonAccounts()[0]);
  });
});

describe('the sources', () => {
  it('reads the example folder', async () => {
    vi.stubEnv('MADISON_COMPANY_DIR', EXAMPLE_DIR);
    const madison = await load();
    expect(madison.madisonWorkspaces().map(({ id, name }) => [id, name])).toEqual([['acme', 'Acme Bikes']]);
    // A new install watches no ad account: the two that exist stand for none, and are off.
    expect(madison.companyConfig().accounts).toEqual([]);
    expect(madison.madisonAccounts().map((account) => [account.platform, account.workspaceId, account.enabled])).toEqual([
      ['google', 'acme', false],
      ['meta', 'acme', false],
    ]);
    expect(madison.madisonConfig().platform).toBe('google');
    expect(madison.companyConfig().allowedEmails).toEqual(['owner@example.com', '@example.com']);
  });

  it('has entries in its comments that work when a person turns them on, as it says', async () => {
    const text = readFileSync(join(EXAMPLE_DIR, 'madison.yaml'), 'utf8');
    const [head, rest] = text.split('accounts: []\n');
    const [entries, tail] = rest.split('\n# Who may log in');
    const own = `${head}accounts:\n${entries.replace(/^#/gm, '')}\n# Who may log in${tail}`;
    const madison = await asFile(own);
    expect(madison.madisonAccounts().map(({ platform, customerId, enabled }) => [platform, customerId, enabled])).toEqual([
      ['google', '1234567890', true],
      ['meta', 'act_1234567890', true],
    ]);
  });

  it('reads company/ at the root of the clone, from any folder in it', async () => {
    for (const path of ['packages/core', 'company', 'web/app']) mkdirSync(join(folder, path), { recursive: true });
    writeFileSync(join(folder, 'packages/core/package.json'), '{}');
    writeFileSync(join(folder, 'company/madison.yaml'), 'workspace: { name: Here }');
    vi.spyOn(process, 'cwd').mockReturnValue(join(folder, 'web/app'));
    expect((await load()).companyConfig().workspace.name).toBe('Here');
    vi.stubEnv('MADISON_COMPANY_DIR', './company');
    expect((await load()).companyConfig().workspace.name).toBe('Here');
  });

  it('takes the JSON of MADISON_COMPANY_CONFIG over the defaults, and the file over both', async () => {
    const fromJson = await asJson({ workspace: { id: 'json' }, accounts: [GOOGLE] });
    expect(fromJson.activeWorkspaceId()).toBe('json');
    expect(fromJson.madisonCustomerIds()).toEqual(['1234567890']);
    expect(fromJson.madisonWorkspace('json').accounts).toBe(fromJson.madisonAccounts());
    const fromFile = await asFile(`workspace: { id: file }\naccounts: [${JSON.stringify(META)}]`);
    expect(fromFile.activeWorkspaceId()).toBe('file');
    expect(fromFile.madisonConfig().customerId).toBe('act_99');
  });

  it('still loads a file that names the settings of removed features: `proposals` of an account, and `sites`', async () => {
    const madison = await asJson({
      workspace: { id: 'old' },
      sites: ['*.acme.com'],
      accounts: [{ ...GOOGLE, proposals: { youtubeChannelId: 'UCexample', sitemapUrl: null, maxInputsPerJob: 25 } }],
    });
    expect(madison.madisonCustomerIds()).toEqual(['1234567890']);
    expect(madison.madisonConfig().retention.proposalDays).toBe(365);
  });

  it('keeps the defaults that a file does not name', async () => {
    const madison = await asFile('schedules: { hourly: "9 * * * *" }');
    expect(madison.madisonCustomerIds()).toEqual(['0000000000', 'act_0000000000']);
    expect(madison.SWEEP_CRONS).toEqual({ hourly: '9 * * * *', daily: '20 6 * * *', weekly: '40 6 * * 1' });
  });

  it('takes the JSON from a caller with no process.env, until the settings are read', async () => {
    vi.resetModules();
    const { provideCompanyConfig } = await import('../company-config');
    provideCompanyConfig(undefined);
    provideCompanyConfig(JSON.stringify({ workspace: { id: 'worker' }, accounts: [GOOGLE] }));
    expect((await import('../config')).madisonConfig().workspaceId).toBe('worker');
    expect(() => provideCompanyConfig('{}')).toThrow(/import its caller first/);
  });

  it('gives a Worker only the JSON, and the browser nothing', async () => {
    const { readCompanySettings: worker } = await import('../company-settings.worker');
    const { readCompanySettings: browser } = await import('../company-settings.browser');
    writeFileSync(join(folder, 'madison.yaml'), 'workspace: { name: File }');
    vi.stubEnv('MADISON_COMPANY_DIR', folder);
    expect(worker()).toBeUndefined();
    expect(worker('{"workspace":{"name":"Given"}}')?.workspace.name).toBe('Given');
    vi.stubEnv('MADISON_COMPANY_CONFIG', '{"workspace":{"name":"Env"}}');
    expect(worker()?.workspace.name).toBe('Env');
    expect(browser()).toBeUndefined();
  });

  it('has the same defaults with no settings as with empty ones', async () => {
    const { companyConfig, parseCompanyConfig } = await load();
    expect(parseCompanyConfig({ raw: {}, source: 'test' })).toEqual(companyConfig());
  });
});

describe('an account', () => {
  it('starts from the thresholds of its platform, with nothing of another company', async () => {
    const { madisonAccounts } = await asJson({ workspace: { id: 'acme' }, accounts: [META, GOOGLE] });
    const [google, meta] = madisonAccounts();
    expect([google.platform, meta.platform]).toEqual(['google', 'meta']);
    for (const account of madisonAccounts()) {
      expect(account).toMatchObject({
        workspaceId: 'acme',
        enabled: true,
        currency: 'USD',
        knownCompetitors: [],
      });
      expect(account.checks['off-brand'].words).toEqual([]);
      expect(account).not.toHaveProperty('target');
      expect(account).not.toHaveProperty('firstYearValueAction');
      // Zernio's name appears in no setting of another company.
      expect(JSON.stringify(account)).not.toMatch(/zernio/i);
    }
    expect(google.checks['cpc-blowout'].minHourSpend).toBe(100);
    expect(meta.checks['cpc-blowout']).toMatchObject({ minHourSpend: 20, minHourBudgetShare: null });
    expect(meta.rulesRunAt).toBe('21:00');
  });

  it('changes only the settings it names, and replaces a list whole', async () => {
    const { madisonConfig } = await asJson({
      accounts: [
        {
          ...GOOGLE,
          customerId: 1234567890,
          knownCompetitors: ['Contoso'],
          checks: {
            'spend-pace': { open: { high: 2 }, budgetMultiple: null },
            frequency: { channelTypes: ['VIDEO'] },
            'off-brand': { words: ['Free'] },
          },
        },
      ],
    });
    expect(madisonConfig()).toMatchObject({
      customerId: '1234567890',
      knownCompetitors: ['Contoso'],
    });
    expect(madisonConfig().checks['spend-pace']).toMatchObject({ open: { high: 2, low: 0.4 }, budgetMultiple: null, confirm: true });
    expect(madisonConfig().checks.frequency).toEqual({ max: 3, channelTypes: ['VIDEO'] });
    expect(madisonConfig().checks['off-brand'].words).toEqual(['free']);
  });

  it('runs as rules only the checks it enables', async () => {
    const { madisonConfig } = await asJson({ accounts: [{ ...GOOGLE, enabledChecks: ['cpc-drift', 'status-flip'] }] });
    expect(madisonConfig().ruleChecks).toEqual(['cpc-drift']);
  });

  it('has a key in the schema for every setting of config.ts', async () => {
    const { madisonAccounts, parseCompanyConfig } = await load();
    const written = madisonAccounts().map(({ workspaceId: _, ...account }) => account);
    expect(parseCompanyConfig({ raw: { accounts: written }, source: 'test' }).accounts).toEqual(written);
    const reloaded = await asJson({ accounts: written });
    expect(reloaded.madisonAccounts()).toEqual(madisonAccounts());
  });

  it('can name every check of Madison', async () => {
    // A person's own rule is not a setting: it is turned off in Zernio.
    const checks = MADISON_CHECK_KEYS.filter((key) => key !== 'user-rule');
    const { madisonConfig } = await asJson({ accounts: [{ ...GOOGLE, enabledChecks: checks }] });
    expect(madisonConfig().enabledChecks).toEqual(checks);
  });

  it('scales its money limits to the daily spend it names, and leaves the ones it names as they are', async () => {
    const { madisonAccounts } = await asJson({
      accounts: [
        { ...GOOGLE, dailySpend: 500, checks: { 'cpc-drift': { minSpend: 7 } } },
        { ...META, dailySpend: 25 },
      ],
    });
    const [google, meta] = madisonAccounts();
    expect(google.dailySpend).toBe(500);
    expect(google.checks['cpc-blowout'].minHourSpend).toBe(500);
    expect(google.checks['cpc-drift']).toMatchObject({ minSpend: 7, lowClickMinSpend: 500 });
    expect(google.checks['keyword-waste']).toMatchObject({ minSpend: 250, criticalSpend: 1500 });
    expect(google.floors).toMatchObject({ spend: 50, clicks: 20, conversions: 3 });
    expect(google.keywordAudit.minTermSpend).toBe(25);
    // A click price is not spend: it does not scale.
    expect(google.checks['term-cpc-outlier']).toMatchObject({ minSpend: 100, minCpc: 40, criticalSpend: 1000 });
    // Meta starts from 20 an hour at 100 a day.
    expect(meta.checks['cpc-blowout'].minHourSpend).toBe(5);
    expect(meta.checks['search-term-waste'].spendFloor).toBe(12.5);
  });

  it('keeps every limit of 100 a day when it names no daily spend, and stops shrinking them under 10 a day', async () => {
    const { madisonAccounts } = await asJson({ accounts: [{ ...GOOGLE, dailySpend: 1 }] });
    const small = madisonAccounts()[0];
    expect(small.dailySpend).toBe(1);
    expect(small.checks['keyword-waste']).toMatchObject({ minSpend: 5, criticalSpend: 30 });
    const { madisonConfig } = await asJson({ accounts: [GOOGLE] });
    expect(madisonConfig().dailySpend).toBe(100);
    expect(madisonConfig().checks['keyword-waste']).toMatchObject({ minSpend: 50, criticalSpend: 300 });
  });
});

describe('a file that changes while Madison runs', () => {
  const fileOf = (...accounts: object[]) => JSON.stringify({ workspace: { id: 'acme' }, accounts });
  it('gives the new ad accounts to everyone after a refresh, and not before', async () => {
    await asFile(fileOf(GOOGLE));
    // The namespaces themselves: `load` copies the values, as no code of Madison may.
    const config = await import('../config');
    const { madisonWorkspaces } = await import('../workspaces');
    writeFileSync(join(folder, 'madison.yaml'), fileOf(META, { ...GOOGLE, customerId: '555' }));
    expect(config.madisonCustomerIds()).toEqual(['1234567890']);
    config.refreshAccounts();
    expect(config.madisonCustomerIds()).toEqual(['555', 'act_99']);
    expect(config.madisonConfig().customerId).toBe('555');
    expect(config.madisonAccount('act_99').platform).toBe('meta');
    expect(madisonWorkspaces()[0].accounts).toBe(config.madisonAccounts());
  });
  it('keeps the accounts when the file is wrong, and says so once', async () => {
    await asFile(fileOf(GOOGLE));
    const config = await import('../config');
    writeFileSync(join(folder, 'madison.yaml'), 'accounts: none');
    expect(() => config.refreshAccounts()).toThrow('accounts');
    expect(() => config.refreshAccounts()).not.toThrow();
    expect(config.madisonCustomerIds()).toEqual(['1234567890']);
  });
  it('changes nothing with no file: the hosted Madison', async () => {
    const config = await asJson({ workspace: { id: 'acme' }, accounts: [GOOGLE] }).then(() => import('../config'));
    const before = config.madisonAccounts();
    config.refreshAccounts();
    expect(config.madisonAccounts()).toBe(before);
  });
});

describe('a mistake stops the start and names the key', () => {
  it.each([
    [{ schedule: {} }, 'schedule: unknown key'],
    [{ schedules: { dayly: 'off' } }, 'schedules.dayly: unknown key'],
    [{ schedules: { daily: '20 6 * *' } }, 'schedules.daily: must be a five-field cron'],
    [{ schedules: { daily: '61 6 * * *' } }, 'schedules.daily: must be a five-field cron'],
    [{ schedules: { daily: '0 20 6 * * *' } }, 'schedules.daily: must be a five-field cron'],
    [{ schedules: { daily: '0 6 L * *' } }, 'schedules.daily: must be a five-field cron'],
    [{ schedules: { weekly: '0 0 31 2 *' } }, 'schedules.weekly: must be a five-field cron'],
    [{ schedules: { daily: '7  * * * *' } }, 'schedules.daily: has the same cron as schedules.hourly'],
    [{ schedules: { hourly: '* * * * *' } }, 'schedules.hourly: has the same cron as schedules.routines'],
    [{ schedules: { timeZone: 'Madrid' } }, 'schedules.timeZone: is not a time zone'],
    [{ workspace: { id: 'acme' } }, 'accounts: is required for the workspace acme'],
    [{ workspace: { id: 'Acme Inc' } }, 'workspace.id: must be lower-case'],
    [{ accounts: [GOOGLE, { ...GOOGLE, customerId: '2' }] }, 'accounts.1.platform: a second google account'],
    [{ accounts: [{ ...GOOGLE, customerId: '123-456-7890' }] }, 'accounts.0.customerId: must be digits only'],
    [{ accounts: [{ ...META, customerId: '99' }] }, 'accounts.0.customerId: must be act_'],
    [{ accounts: [{ ...GOOGLE, socialAccountId: 12 }] }, 'accounts.0.socialAccountId: must be a Zernio id, in quotes'],
    [{ accounts: [{ ...GOOGLE, currency: undefined }] }, 'accounts.0.currency: '],
    [{ accounts: [{ ...GOOGLE, firstYearValueAction: 'Lead value' }] }, 'accounts.0.firstYearValueAction: unknown key'],
    [{ accounts: [{ ...GOOGLE, target: { kind: 'none' } }] }, 'accounts.0.target: unknown key'],
    [{ accounts: [{ ...GOOGLE, checks: { 'spend-pace': { opne: {} } } }] }, 'accounts.0.checks.spend-pace.opne: unknown key'],
    [{ accounts: [{ ...GOOGLE, checks: { 'cpc-drift': { minSpend: '50' } } }] }, 'accounts.0.checks.cpc-drift.minSpend: '],
    [{ accounts: [{ ...GOOGLE, ruleChecks: ['off-brand'] }] }, 'accounts.0.ruleChecks.0: '],
    [
      { accounts: [{ ...GOOGLE, competitorAdGroupPattern: 'Rival: .+' }] },
      'accounts.0.competitorAdGroupPattern: must be a regular expression',
    ],
    [
      { accounts: [{ ...GOOGLE, competitorAdGroupPattern: '(a)(b)' }] },
      'accounts.0.competitorAdGroupPattern: must be a regular expression',
    ],
    [{ accounts: [{ ...GOOGLE, competitorAdGroupPattern: '(' }] }, 'accounts.0.competitorAdGroupPattern: must be a regular expression'],
    [{ accounts: [{ ...GOOGLE, dailySpend: 0 }] }, 'accounts.0.dailySpend: '],
    [{ allowedEmails: ['example.com'] }, 'allowedEmails.0: must be an email address or @domain'],
    [{ adsDashboardUrl: 'javascript:alert(1)' }, 'adsDashboardUrl: Invalid URL'],
    [{ accounts: [{ ...GOOGLE, leadActions: [['lead']] }] }, 'accounts.0.leadActions: is for a meta account only'],
    [{ accounts: [{ ...META, leadActions: [[]] }] }, 'accounts.0.leadActions.0: '],
    [{ accounts: [{ ...META, leadActions: [['lead', 'lead']] }] }, 'accounts.0.leadActions.0: names a key twice'],
    [
      { searchIntents: { instructions: 'What does it want?', products: [{ ...WIDGETS, key: MADISON_COMPETITOR_INTENT }] } },
      `searchIntents.products.0.key: ${MADISON_COMPETITOR_INTENT} is an answer of its own`,
    ],
    [{ searchIntents: { products: [WIDGETS] } }, 'searchIntents.instructions: '],
    [{ searchIntents: { instructions: 'What does it want?', products: [] } }, 'searchIntents.products: '],
    [
      { searchIntents: { instructions: 'What does it want?', products: [{ ...WIDGETS, key: MADISON_OFF_INTENT }] } },
      `searchIntents.products.0.key: ${MADISON_OFF_INTENT} is an answer of its own`,
    ],
    [
      { searchIntents: { instructions: 'What does it want?', products: [WIDGETS, { ...WIDGETS, label: 'Other' }] } },
      'searchIntents.products.1.key: a second product widgets',
    ],
    [
      { searchIntents: { instructions: 'What does it want?', products: [{ ...WIDGETS, key: 'Widgets' }] } },
      'searchIntents.products.0.key: must be lower-case',
    ],
    [
      { searchIntents: { instructions: 'What does it want?', products: [{ ...WIDGETS, pitch: undefined }] } },
      'searchIntents.products: needs at least one product with a pitch',
    ],
    [{ searchIntents: { instructions: 'What does it want?', products: [{ ...WIDGETS, pitch: '' }] } }, 'searchIntents.products.0.pitch: '],
  ])('%j', async (settings, message) => {
    const { parseCompanyConfig } = await load();
    expect(() => parseCompanyConfig({ raw: settings, source: 'madison.yaml' })).toThrow(
      `Wrong company settings in madison.yaml: ${message}`,
    );
  });

  it('refuses an empty file, broken YAML or JSON, and a named folder with no settings', async () => {
    await expect(asFile('')).rejects.toThrow(/Wrong company settings in .*madison\.yaml/);
    await expect(asFile('schedules: [')).rejects.toThrow(/madison\.yaml is not valid YAML/);
    vi.stubEnv('MADISON_COMPANY_DIR', join(folder, 'nowhere'));
    await expect(load()).rejects.toThrow(/there is no .*nowhere/);
    vi.stubEnv('MADISON_COMPANY_DIR', '');
    mkdirSync(join(folder, 'company'));
    writeFileSync(join(folder, 'company/madison.yml'), 'workspace: { name: Misnamed }');
    await expect(load()).rejects.toThrow(/there is no .*company\/madison\.yaml/);
    vi.stubEnv('MADISON_COMPANY_CONFIG', '{');
    await expect(load()).rejects.toThrow('MADISON_COMPANY_CONFIG is not valid JSON');
  });
});

describe('the schedules', () => {
  it('tell the sweeps apart and say when each runs next', async () => {
    const { nextRunsOf, companyConfig, sweepKindForCron, SWEEP_CRONS } = await asJson({
      schedules: { timeZone: 'Europe/Madrid', hourly: '*/30 9-17 * * mon-fri', daily: ' 0  8 * * * ', weekly: '0 9 * * 5' },
    });
    expect(SWEEP_CRONS).toEqual({ hourly: '*/30 9-17 * * mon-fri', daily: '0 8 * * *', weekly: '0 9 * * 5' });
    expect(sweepKindForCron('0 8 * * *')).toBe('daily');
    expect(sweepKindForCron('20 6 * * *')).toBeNull();
    // Friday 18:00 in Madrid: the next half hour of the working week is on Monday.
    expect(nextRunsOf(companyConfig().schedules, new Date('2026-10-09T16:00:00Z')).hourly).toBe('2026-10-12T07:00:00.000Z');
    // 08:00 in Madrid is 06:00 UTC in summer and 07:00 in winter.
    expect(nextRunsOf(companyConfig().schedules, new Date('2026-10-23T12:00:00Z')).daily).toBe('2026-10-24T06:00:00.000Z');
    expect(nextRunsOf(companyConfig().schedules, new Date('2026-10-25T12:00:00Z')).daily).toBe('2026-10-26T07:00:00.000Z');
    expect(nextRunsOf(companyConfig().schedules, new Date('2026-10-08T12:00:00Z')).weekly).toBe('2026-10-09T07:00:00.000Z');
  });

  it('say the next runs of the start, also after madison.yaml changed: the scheduler reads it once', async () => {
    const madison = await asFile('schedules: { daily: "20 6 * * *" }');
    const now = new Date('2026-10-08T05:00:00Z');
    expect(madison.nextRunsNow(now).daily).toBe('2026-10-08T06:20:00.000Z');
    writeFileSync(join(folder, 'madison.yaml'), 'schedules: { daily: "0 8 * * *", timeZone: Europe/Madrid }');
    expect(madison.reloadCompanyConfig()).toBe(true);
    expect(madison.companyConfig().schedules.daily).toBe('0 8 * * *');
    expect(madison.nextRunsNow(now)).toMatchObject({ daily: '2026-10-08T06:20:00.000Z', timeZone: 'UTC' });
  });

  it('give no sweep to a kind that is off', async () => {
    const { nextRunsOf, companyConfig, sweepKindForCron, SWEEP_CRONS, ROUTINE_CRON } = await asFile(
      'schedules: { weekly: off, routines: off }',
    );
    expect(SWEEP_CRONS.weekly).toBeNull();
    expect(ROUTINE_CRON).toBeNull();
    expect(nextRunsOf(companyConfig().schedules, new Date()).weekly).toBeNull();
    expect(sweepKindForCron('off')).toBeNull();
    expect(sweepKindForCron('40 6 * * 1')).toBeNull();
  });
});

it('counts the domains of allowedEmails as the company, for who made a change', async () => {
  vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify({ allowedEmails: ['@example.com', 'pat@agency.example.net', '@example.org'] }));
  vi.resetModules();
  const { changeOrigin, staffEmailDomains } = await import('../classify-change');
  expect(staffEmailDomains()).toEqual(['@example.com', '@example.org']);
  const originOf = (actor: string) => changeOrigin({ actor, client: 'GOOGLE_ADS_RECOMMENDATIONS' });
  expect(['sam@example.com', 'sam@example.org', 'pat@agency.example.net', 'sam@example.net'].map(originOf)).toEqual([
    'staff',
    'staff',
    'platform',
    'platform',
  ]);
});

it('takes the address of the ads dashboard', async () => {
  const madison = await asJson({ adsDashboardUrl: 'https://ads.example.com/all' });
  expect(madison.companyConfig().adsDashboardUrl).toBe('https://ads.example.com/all');
});

describe('the search intents', () => {
  it('are absent with no settings', async () => {
    expect((await load()).companyConfig().searchIntents).toBeUndefined();
  });

  it('take the products and fill the texts of the two other answers', async () => {
    const madison = await asJson({ searchIntents: { instructions: 'What does it want?', products: [WIDGETS] } });
    const { DEFAULT_SEARCH_INTENT_TEXTS } = await import('../company-defaults');
    expect(madison.companyConfig().searchIntents).toEqual({
      instructions: 'What does it want?',
      products: [WIDGETS],
      ...DEFAULT_SEARCH_INTENT_TEXTS,
    });
    const own = await asJson({
      searchIntents: {
        instructions: 'What does it want?',
        products: [WIDGETS, { key: 'gifts', label: 'Gift cards' }],
        competitor: 'Another shop.',
        offIntent: 'No buyer.',
      },
    });
    expect(own.companyConfig().searchIntents?.products[1]).toEqual({ key: 'gifts', label: 'Gift cards' });
    expect(own.companyConfig().searchIntents).toMatchObject({ competitor: 'Another shop.', offIntent: 'No buyer.' });
  });
});

describe('the lead actions of a Meta account', () => {
  it("are the account's when it names them, and absent when not, so Meta's standard leads count", async () => {
    const madison = await asJson({ accounts: [GOOGLE, { ...META, leadActions: [['complete_registration'], ['lead']] }] });
    expect(madison.madisonAccount('act_99').leadActions).toEqual([['complete_registration'], ['lead']]);
    expect(madison.madisonAccount('1234567890').leadActions).toBeUndefined();
    expect((await asJson({ accounts: [META] })).madisonConfig().leadActions).toBeUndefined();
  });
});

describe('the sites of a job', () => {
  it('are hosts: nothing reads them now (jobs fetch no pages), and a file that names them still loads', async () => {
    const { parseCompanyConfig } = await load();
    const sitesOf = (sites: unknown) => parseCompanyConfig({ raw: { sites }, source: 'test' }).sites;
    expect(sitesOf(undefined)).toBeUndefined();
    expect(sitesOf([' Example.com ', '*.acme.co.uk', 'youtube.com'])).toEqual(['example.com', '*.acme.co.uk', 'youtube.com']);
    for (const site of [
      'https://example.com',
      'example.com/shop',
      'localhost',
      '127.0.0.1',
      '*.com',
      '*',
      '*example.com',
      'a.*.com',
      '',
      3,
    ]) {
      expect(() => sitesOf([site])).toThrow('sites.0');
    }
  });
});
