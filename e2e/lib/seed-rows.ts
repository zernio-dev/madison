import { createHash } from 'node:crypto';

// The rows of the made-up Monitoring. No import of the self-hosted stack here: the suite of the cloud chats uses it with its own database.

/** A 24-character id, as the tables use (`char(24)`), the same for the same label. */
export const newId = (label: string) => createHash('md5').update(label).digest('hex').slice(0, 24);
export const id = (label: string) => `'${newId(label)}'`;
export const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
export const json = (value: unknown) => `${quote(JSON.stringify(value))}::jsonb`;

export const CUSTOMER = '1234567890';

/**
 * Where a seed writes: a database (`run`, a query) and the workspace its rows carry. By default the self-hosted stack's, whose
 * workspace is the company's; a spec of the cloud passes `cloudSql` and the workspace of its person (e2e/lib/cloud.ts).
 */
export interface SeedTarget {
  run: (query: string) => string;
  workspace: string;
}

interface Problem {
  key: string;
  check: string;
  severity: 'info' | 'warn' | 'critical';
  title: string;
  cause: string;
  campaignId: string;
  campaignName: string;
  evidence: Record<string, number>;
  hoursAgo: number;
}

// The evidence keys are the ones that `describeFinding` reads (packages/core/madison/feed/describe-finding.ts).
const PROBLEMS: Problem[] = [
  {
    key: 'cpc-blowout:7001',
    check: 'cpc-blowout',
    severity: 'critical',
    title: 'Click price on Example Brand Search is 3.1 times its usual',
    cause: 'A new competitor bids on the brand name, so each click costs more.',
    campaignId: '7001',
    campaignName: 'Example Brand Search',
    evidence: { cpc: 4.65, usualCpc: 1.5, ratio: 3.1, clicks: 212, spend: 985.8, hour: 18, dailyBudget: 1500 },
    hoursAgo: 2,
  },
  {
    key: 'zero-delivery:7003',
    check: 'zero-delivery',
    severity: 'warn',
    title: 'Example Retargeting has shown no ads for 6 hours',
    cause: 'The audience list was replaced, and the ad group has no one in it yet.',
    campaignId: '7003',
    campaignName: 'Example Retargeting',
    evidence: { hoursWithoutImpressions: 6, expectedImpressions: 300 },
    hoursAgo: 5,
  },
  {
    key: 'budget-limited:7002',
    check: 'budget-limited',
    severity: 'info',
    title: 'Example Shopping reaches its daily budget before noon',
    cause: 'Demand is up, and the daily budget is small.',
    campaignId: '7002',
    campaignName: 'Example Shopping',
    evidence: { lostToBudget: 31, lostToRank: 5, searchImpressionShare: 52.4 },
    hoursAgo: 9,
  },
];

/** Three campaigns with a week of made-up figures, for the figures of the report. */
const CAMPAIGNS = [
  { id: '7001', name: 'Example Brand Search', spend: 1180, impressions: 52000, clicks: 2310, conversions: 96 },
  { id: '7002', name: 'Example Shopping', spend: 840, impressions: 91000, clicks: 3050, conversions: 71 },
  { id: '7003', name: 'Example Retargeting', spend: 310, impressions: 40000, clicks: 640, conversions: 18 },
];

const windowOf = ({
  spend,
  impressions,
  clicks,
  conversions,
}: {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}) => ({
  spend,
  impressions,
  clicks,
  conversions,
  cpa: Math.round((spend / conversions) * 100) / 100,
  ctr: Math.round((clicks / impressions) * 10000) / 10000,
});

/** What one watched ad account gets: its problems, its campaigns and its daily report. */
interface World {
  customer: string;
  channel: string;
  problems: Problem[];
  campaigns: typeof CAMPAIGNS;
  reportTitle: string;
  reportBody: string;
  writeup: Record<string, unknown>;
}

const GOOGLE: World = {
  customer: CUSTOMER,
  channel: 'SEARCH',
  problems: PROBLEMS,
  campaigns: CAMPAIGNS,
  reportTitle: 'Spend is on pace, two campaigns need a look',
  reportBody: 'Spend is on pace for the month. Click price on Example Brand Search and a stopped campaign need a look today.',
  writeup: {
    noticing: [
      'Click price on Example Brand Search is 3.1 times its usual since yesterday evening.',
      'Example Retargeting has shown no ads since 03:00.',
    ],
    fyi: ['Spend is on pace for the month: 52% of the budget after 16 days.'],
    watchlist: [],
    campaigns: [
      { campaignId: '7001', read: 'Clicks cost more than usual. Check the bids and the new competitors.' },
      { campaignId: '7002', read: 'Steady. It reaches its daily budget before noon.' },
    ],
    changes: ['The daily budget of Example Shopping went from 60 to 80 on Monday.'],
  },
};

/** The Meta ad account that the walk chooses (`usual()` of e2e/lib/fake.ts). */
export const META_CUSTOMER = 'act_5550001';

const META: World = {
  customer: META_CUSTOMER,
  channel: 'FEED',
  problems: [
    {
      key: 'cpc-drift:8001',
      check: 'cpc-drift',
      severity: 'warn',
      title: 'Click price on Example Meta Prospecting is 1.8 times its usual',
      cause: 'The audience is smaller since Monday, so each click costs more.',
      campaignId: '8001',
      campaignName: 'Example Meta Prospecting',
      evidence: { cpc: 0.62, usualCpc: 0.34, ratio: 1.8, clicks: 1100, spend: 682, dailyBudget: 150 },
      hoursAgo: 3,
    },
  ],
  campaigns: [
    { id: '8001', name: 'Example Meta Prospecting', spend: 960, impressions: 210000, clicks: 3900, conversions: 64 },
    { id: '8002', name: 'Example Meta Retargeting', spend: 420, impressions: 88000, clicks: 1500, conversions: 52 },
  ],
  reportTitle: 'Meta spend is steady, one campaign pays more per click',
  reportBody: 'Meta spend is steady. Click price on Example Meta Prospecting is up, and Example Meta Retargeting converts well.',
  writeup: {
    noticing: ['Click price on Example Meta Prospecting is 1.8 times its usual since Monday.'],
    fyi: ['Example Meta Retargeting has the lowest cost per lead of the account.'],
    watchlist: [],
    campaigns: [
      { campaignId: '8001', read: 'Clicks cost more than usual. The audience got smaller.' },
      { campaignId: '8002', read: 'Steady, and the cheapest leads of the account.' },
    ],
    changes: [],
  },
};

/**
 * Made-up problems and one daily report in the database, so that Monitoring is not all zeros in the screenshots: three open problems, the
 * alerts of two of them, and a daily report (the sweep that built it, the job that wrote it, its write-up and the figures of three
 * campaigns). Names, ids and numbers are made up. It adds rows only: `freshMadison` empties them. Call it after the set-up, with the
 * company folder as setup made it.
 */
function seedAccount(world: World, { run, workspace: seededIn }: SeedTarget): void {
  const workspace = quote(seededIn);
  const customer = quote(world.customer);
  const date = new Date(Date.now() - 24 * 3_600_000).toISOString().slice(0, 10);
  const findings = world.problems.map(
    (problem) =>
      `(${id(`finding-${world.customer}-${problem.key}`)}, ${customer}, ${quote(problem.key)}, ${quote(problem.check)}, 'condition', ${quote(problem.title)}, ${json({ campaignId: problem.campaignId, campaignName: problem.campaignName })}, ${quote(problem.severity)}, 'open', now() - interval '${problem.hoursAgo} hours', now() - interval '1 hour', 1, ${json(problem.evidence)}, now(), now(), ${workspace})`,
  );
  const alerts = world.problems
    .filter(({ severity }) => severity !== 'info')
    .map(
      (problem) =>
        `(${id(`alert-${world.customer}-${problem.key}`)}, ${customer}, 'alert', ${quote(`alert:${problem.key}`)}, ${quote(problem.campaignId)}, ${quote(problem.title)}, ${quote(`**Cause:** ${problem.cause}\n\nMadison compared the last 24 hours with the weeks before.`)}, '[]'::jsonb, ${problem.severity === 'critical' ? "'high'" : "'normal'"}, ${json([newId(`finding-${world.customer}-${problem.key}`)])}, ${quote(date)}, NULL, ${id(`job-alerts-${world.customer}`)}, now() - interval '${problem.hoursAgo} hours', now(), now(), ${workspace})`,
    );
  const { writeup } = world;
  const sweep = `(${id(`sweep-daily-${world.customer}`)}, 'daily', 'cron', ${customer}, now() - interval '50 minutes', now() - interval '45 minutes', 'ok', ${json({ checks: {}, sources: {}, counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 0 } })}, ${json({ kind: 'daily', date })}, now(), now(), ${workspace})`;
  const job = `(${id(`job-brief-${world.customer}`)}, ${customer}, 'daily-review', ${id(`sweep-daily-${world.customer}`)}, '{}'::jsonb, 'scheduled', '[]'::jsonb, 'succeeded', now() - interval '45 minutes', now() - interval '35 minutes', ${json({ stored: 1, items: 1, skipped: 0 })}, now(), now(), ${workspace})`;
  const report = `(${id(`brief-today-${world.customer}`)}, ${customer}, 'brief', ${quote(`brief:${date}`)}, NULL, ${quote(world.reportTitle)}, ${quote(world.reportBody)}, '[]'::jsonb, 'normal', ${json(world.problems.slice(0, 2).map(({ key }) => newId(`finding-${world.customer}-${key}`)))}, ${quote(date)}, ${json(writeup)}, ${id(`job-brief-${world.customer}`)}, now() - interval '35 minutes', now(), now(), ${workspace})`;
  const scorecards = world.campaigns.map((campaign) => {
    const week = windowOf(campaign);
    const day = {
      spend: Math.round(campaign.spend / 7),
      impressions: Math.round(campaign.impressions / 7),
      clicks: Math.round(campaign.clicks / 7),
      conversions: Math.round(campaign.conversions / 7),
    };
    const share = campaign.conversions / world.campaigns.reduce((sum, one) => sum + one.conversions, 0);
    const spendShare = campaign.spend / world.campaigns.reduce((sum, one) => sum + one.spend, 0);
    return `(${id(`scorecard-${campaign.id}`)}, ${customer}, ${quote(campaign.id)}, ${quote(date)}, ${quote(campaign.name)}, ${quote(world.channel)}, ${json(day)}, ${json({ w0: week, w1: windowOf({ ...campaign, spend: campaign.spend * 0.95, conversions: campaign.conversions - 3 }), w2: windowOf({ ...campaign, spend: campaign.spend * 0.9, conversions: campaign.conversions - 5 }) })}, ${json({ baseline: { median: week.cpa, mad: 0.6, n: 8 }, vsBaseline: 0.2 })}, ${json({ conversionShare: share, spendShare, index: share / spendShare })}, now(), now(), ${workspace})`;
  });
  run(
    `INSERT INTO madison_findings (id, customer_id, key, check_key, lifecycle, title, scope, severity, state, first_seen_at, last_seen_at, occurrences, evidence, created_at, updated_at, workspace_id) VALUES ${findings.join(', ')}`,
  );
  run(
    `INSERT INTO madison_sweeps (id, kind, trigger, customer_id, started_at, finished_at, status, summary, report, created_at, updated_at, workspace_id) VALUES ${sweep}`,
  );
  run(
    `INSERT INTO madison_agent_jobs (id, customer_id, kind, sweep_id, params, reason, candidates, status, requested_at, finished_at, outcome, created_at, updated_at, workspace_id) VALUES ${job}`,
  );
  run(
    `INSERT INTO madison_feed_items (id, customer_id, kind, dedupe_key, campaign_id, title, body, actions, importance, finding_ids, period, writeup, source_job_id, published_at, created_at, updated_at, workspace_id) VALUES ${[...alerts, report].join(', ')}`,
  );
  run(
    `INSERT INTO madison_campaign_scorecards (id, customer_id, campaign_id, date, campaign_name, channel_type, day, windows, cpa, efficiency, created_at, updated_at, workspace_id) VALUES ${scorecards.join(', ')}`,
  );
}

/** Made-up problems and a daily report for the Google ad account and for the Meta ad account of the walk. */
export function seedMonitoringRows(target: SeedTarget): void {
  seedAccount(GOOGLE, target);
  seedAccount(META, target);
}
