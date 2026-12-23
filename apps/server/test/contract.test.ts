import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkJobConsistency } from '../src/job-checks.ts'
import { buildPrompt, EMPTY_RESULTS, TASKS } from '../src/job-prompts.ts'
import { checkJobResult, parseCreateJob } from '../src/schema.ts'
import type { Job } from '../src/types.ts'

// Sample jobs as the app sends them and results as Madison answers them under the v4 contract
// (packages/core/madison/docs/AGENT-CONTRACT.md): each result passes the kind's schema and its consistency rules against the input.

const JOB_ID = 'a'.repeat(24)
const F1 = '0123456789abcdef01234567'
const F2 = '0123456789abcdef01234568'
const BRAND = '2010000001'
const GENERIC = '2010000002'

const account = {
  customerId: '1234567890',
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  now: '2026-10-22T05:30:00.000Z',
  accountDate: '2026-10-22',
}
const lookups = {
  tools: [
    'ad_insights_get_campaign_analytics',
    'ad_campaigns_get_ads_timeline',
    'ad_insights_get_ads_search_terms',
    'ad_accounts_get_ads_activity_log',
  ],
  note: 'Call these tools for anything the input does not carry.',
}
const feedbackStats = { reviews: 12, agree: 9, disagree: 3, byKind: { alert: { agree: 5, disagree: 3 }, brief: { agree: 4, disagree: 0 } } }
const finding = (id: string, campaignId: string, patch: Record<string, unknown> = {}) => ({
  id,
  key: `cpc-drift:${campaignId}`,
  checkKey: 'cpc-drift',
  lifecycle: 'condition',
  severity: 'warn',
  state: 'open',
  title: 'Cost per click up',
  headline: 'Brand: cost per click 3.40 against 1.80 usual',
  detail: 'Spend 412.30 EUR on 121 clicks.',
  scope: { campaignId },
  evidence: { cpc: 3.4, spend: 412.3 },
  baseline: null,
  firstSeenAt: '2026-10-19T05:20:00.000Z',
  lastSeenAt: '2026-10-22T05:20:00.000Z',
  occurrences: 4,
  changedThisSweep: null,
  openAlert: null,
  previousReview: null,
  ...patch,
})
const campaignRow = (campaignId: string, campaignName: string, spend: number, conversions: number) => ({
  campaignId,
  campaignName,
  channelType: 'SEARCH',
  spend,
  clicks: Math.round(spend / 1.8),
  conversions,
  cpc: 1.8,
  cpa: conversions > 0 ? Math.round((spend / conversions) * 100) / 100 : null,
  impressionShare: { share: 0.41, lostToBudget: 0.22, lostToRank: 0.37 },
})
const review = (findingId: string, patch: Record<string, unknown> = {}) => ({
  findingId,
  important: true,
  verdict: 'real',
  confidence: 0.8,
  cause: 'No change explains it; the Brand CPC rose with a new competitor on the term.',
  explanation:
    "Brand spent 412.30 EUR for 3 conversions, 137.43 EUR each against 60 EUR usually. Nothing in the week's changes explains it.",
  proposedFix: {
    action: 'Lower the target CPA to 90 EUR',
    target: `Brand (${BRAND})`,
    rationale: 'A target CPA of 90 EUR brings the cost per conversion back toward its usual 60 EUR.',
  },
  ...patch,
})
const action = {
  label: 'Lower Brand target CPA',
  action: 'Lower the target CPA to 90 EUR',
  target: `Brand (${BRAND})`,
  rationale: 'Cost per conversion 137 EUR over 7 days against 60 EUR usually',
}
const alert = (findingIds: string[], campaignId: string) => ({
  kind: 'alert',
  campaignId,
  findingIds,
  title: 'Brand: cost per conversion above usual for four days',
  body: '**137 EUR per conversion** over the last 7 days against 60 EUR usually (spend 412.30 EUR, 3 conversions). Nothing explains it.',
  actions: [action],
  importance: 'normal',
})

test('a sample daily-review result validates on this side and fits its input', () => {
  const input = {
    kind: 'daily',
    date: '2026-10-20',
    account,
    figures: {
      from: '2026-10-14',
      to: '2026-10-20',
      spend: 1180.5,
      clicks: 655,
      conversions: 11,
      cpc: 1.8,
      cpa: 107.32,
    },
    campaigns: [campaignRow(BRAND, 'Brand', 412.3, 3), campaignRow(GENERIC, 'Generic', 768.2, 8)],
    findings: [finding(F1, BRAND)],
    signalCounts: [
      { checkKey: 'search-term-waste', severity: 'warn', count: 3 },
      { checkKey: 'creative-quality', severity: 'info', count: 2 },
    ],
    changes: {
      staff: [
        {
          at: '2026-10-21T09:12:00.000Z',
          actor: 'ana@example.com',
          client: 'GOOGLE_ADS_WEB_CLIENT',
          operation: 'UPDATE',
          resourceType: 'CAMPAIGN_BUDGET',
          campaignId: GENERIC,
          campaignName: 'Generic',
          adGroupId: null,
          text: 'Daily budget 80 → 100 EUR',
          fields: [{ path: 'amount_micros', from: '80000000', to: '100000000' }],
          movesSpend: true,
        },
      ],
      google: [],
    },
    previous: {
      date: '2026-10-19',
      headline: 'Generic carries the week; Brand cost per conversion rising',
      watchlist: [
        { campaignId: BRAND, concern: 'cpa', level: 'watch', reason: 'CPA 95 vs 60 usual', value: 95, reference: 60, since: '2026-10-18' },
      ],
    },
    notes: [
      { campaignId: BRAND, campaignName: 'Brand', staffNote: 'Defensive brand coverage, keep on.', madisonNote: null, madisonNoteAt: null },
    ],
    openAlerts: [],
    feedbackStats,
    lookups,
  }
  const result = {
    findings: [review(F1)],
    feedItems: [
      {
        kind: 'brief',
        campaignId: null,
        findingIds: [],
        title: 'Week to 20 Oct: 11 signups at 107.32 EUR; Brand is the drag',
        actions: [action],
        importance: 'normal',
      },
      alert([F1], BRAND),
    ],
    report: {
      noticing: [
        'Generic brought 8 of the 11 signups at 96 EUR each; it carries the account.',
        'Brand ran four days at 137 EUR a signup against 60 usually, with no change to explain it.',
      ],
      fyi: ['Generic loses 22% of impression share to budget while its CPA holds: room to raise the budget.'],
      watchlist: [
        { campaignId: BRAND, concern: 'cpa', level: 'act', reason: 'CPA 137 vs 60 usual, four days running', value: 137, reference: 60 },
      ],
      campaigns: [
        { campaignId: BRAND, read: 'Spending 412.30 EUR for 3 signups; CPA above its usual since Friday.' },
        { campaignId: GENERIC, read: 'Healthy: 8 signups at 96 EUR, budget-limited at 22%.' },
      ],
      changes: ['21 Oct, ana: Generic daily budget 80 → 100 EUR (spend-moving).'],
    },
    notes: [
      {
        campaignId: BRAND,
        note: 'Defensive brand coverage (staff). CPA rose from 17 Oct with a new competitor on the brand term.',
      },
    ],
  }
  assert.equal(checkJobResult('daily-review', result), null)
  assert.equal(checkJobConsistency('daily-review', input, result), null)
  assert.equal(EMPTY_RESULTS['daily-review'], undefined)
  const prompt = buildPrompt({
    kind: 'daily-review',
    job: { id: JOB_ID, kind: 'daily-review', params: { date: '2026-10-22' } } as unknown as Job,
    task: TASKS['daily-review']!,
    data: input,
  })
  assert.match(prompt, /^You are running as an unattended job \(kind: daily-review, date 2026-10-22\)\./)
})

test('a sample weekly-review result validates on this side and fits its input', () => {
  const input = {
    kind: 'weekly',
    date: '2026-10-18',
    account,
    figures: {
      from: '2026-10-12',
      to: '2026-10-18',
      spend: 1096.4,
      clicks: 609,
      conversions: 10,
      cpc: 1.8,
      cpa: 109.64,
    },
    campaigns: [campaignRow(BRAND, 'Brand', 380.1, 3), campaignRow(GENERIC, 'Generic', 716.3, 7)],
    findings: [
      finding(F1, BRAND, {
        openAlert: {
          feedItemId: 'b'.repeat(24),
          title: 'Brand: cost per conversion above usual',
          verdict: 'real',
          publishedAt: '2026-10-20T06:40:00.000Z',
          usefulness: 'useful',
          usefulnessNote: null,
        },
      }),
    ],
    signalCounts: [],
    changes: {
      staff: [],
      google: [
        {
          at: '2026-10-16T02:10:00.000Z',
          actor: null,
          client: 'GOOGLE_ADS_RECOMMENDATIONS',
          operation: 'UPDATE',
          resourceType: 'CAMPAIGN_BUDGET',
          campaignId: GENERIC,
          campaignName: 'Generic',
          adGroupId: null,
          text: 'Daily budget 70 → 80 EUR (auto-applied recommendation)',
          fields: [{ path: 'amount_micros', from: '70000000', to: '80000000' }],
          movesSpend: true,
        },
      ],
    },
    previous: { date: '2026-10-11', headline: 'A steady week at 98 EUR a signup', watchlist: [] },
    notes: [],
    openAlerts: [
      {
        feedItemId: 'b'.repeat(24),
        campaignId: BRAND,
        findingIds: [F1],
        title: 'Brand: cost per conversion above usual',
        verdict: 'real',
        publishedAt: '2026-10-20T06:40:00.000Z',
        usefulness: 'useful',
        usefulnessNote: null,
      },
    ],
    feedbackStats,
    lookups,
  }
  const result = {
    feedItem: {
      kind: 'weekly',
      campaignId: null,
      findingIds: [],
      title: 'Week to 18 Oct: 10 signups on 1096.40 EUR; Brand CPA up, Generic budget-limited',
      actions: [
        action,
        {
          label: 'Raise Generic budget',
          action: 'Raise the daily budget to 120 EUR',
          target: `Generic (${GENERIC})`,
          rationale: '22% of impression share lost to budget at a steady CPA',
        },
      ],
      importance: 'normal',
    },
    report: {
      noticing: ['The account paid 109.64 EUR a signup, close to last week.', 'Brand is the only campaign whose CPA is up.'],
      fyi: ['Google raised the Generic budget to 80 EUR on 16 Oct through an auto-applied recommendation.'],
      campaigns: [
        { campaignId: BRAND, read: '127 EUR a signup on 380.10 EUR; holding costs money until the CPA comes down.' },
        { campaignId: GENERIC, read: '102 EUR a signup and budget-limited: the place to put the next euro.' },
      ],
      changes: ['16 Oct, Google: Generic daily budget 70 → 80 EUR, auto-applied.'],
    },
    notes: [
      {
        campaignId: GENERIC,
        note: "The account's volume campaign; budget-limited every week since 5 Oct, Google keeps nudging its budget up.",
      },
    ],
  }
  assert.equal(checkJobResult('weekly-review', result), null)
  assert.equal(checkJobConsistency('weekly-review', input, result), null)
  assert.equal(EMPTY_RESULTS['weekly-review'], undefined)
})

test('a requested hourly-triage job carries findingIds and may rewrite the standing alert', () => {
  const ids = `${F1},${F2}`
  const job = parseCreateJob({ id: JOB_ID, kind: 'hourly-triage', params: { findingIds: ids } })
  assert.deepEqual(job, { id: JOB_ID, kind: 'hourly-triage', params: { findingIds: ids } })
  const input = {
    sweep: null,
    account,
    findings: [
      finding(F1, BRAND, {
        why: 'requested',
        openAlert: {
          feedItemId: 'b'.repeat(24),
          title: 'Brand: cost per conversion above usual',
          verdict: 'real',
          publishedAt: '2026-10-20T06:40:00.000Z',
          usefulness: 'not-useful',
          usefulnessNote: 'We know, the competitor launched.',
        },
        previousReview: { ...review(F1), reviewedAt: '2026-10-20T06:40:00.000Z' },
      }),
      finding(F2, BRAND, { key: `spend-pace:${BRAND}`, checkKey: 'spend-pace', why: 'requested', evidence: { ratio: 1.7, hour: 9 } }),
    ],
    omitted: { count: 2, byCheck: { 'budget-limited': 2 } },
    campaigns: [
      {
        id: BRAND,
        name: 'Brand',
        status: 'ENABLED',
        servingStatus: 'SERVING',
        primaryStatus: 'ELIGIBLE',
        primaryStatusReasons: [],
        budgetMicros: 60000000,
        biddingStrategyType: 'TARGET_CPA',
        channelType: 'SEARCH',
        role: null,
        today: null,
        scorecard: null,
      },
    ],
    changes: { staff: [], google: [] },
    notes: [],
    lastBrief: null,
    recentAlerts: [],
    feedbackStats,
    lookups,
  }
  const result = {
    summary:
      'Brand CPA is still up, now with the competitor named as the cause; the pace signal is the same problem and does not need a second alert.',
    findings: [
      review(F1, { verdict: 'real', cause: 'A competitor bidding on the brand term since 17 Oct (staff note).' }),
      review(F2, {
        important: false,
        verdict: 'expected',
        confidence: 0.7,
        cause: 'Same competitor: CPC up, spend pacing 1.7x on an unchanged budget.',
        proposedFix: null,
      }),
    ],
    feedItems: [alert([F1], BRAND)],
    notes: [
      {
        campaignId: BRAND,
        note: 'Defensive brand coverage (staff). A competitor bids on the brand term since 17 Oct; the CPA stays up until the CPA target is lowered.',
      },
    ],
  }
  assert.equal(checkJobResult('hourly-triage', result), null)
  assert.equal(checkJobConsistency('hourly-triage', input, result), null)
  const prompt = buildPrompt({
    kind: 'hourly-triage',
    job: { ...job, status: 'queued' } as unknown as Job,
    task: TASKS['hourly-triage']!,
    data: input,
  })
  assert.match(prompt, new RegExp(`^You are running as an unattended job \\(kind: hourly-triage, findingIds ${F1},${F2}\\)\\.`))
  // Nothing to review (the alert's findings all resolved): the service answers without the agent.
  assert.deepEqual(EMPTY_RESULTS['hourly-triage']!({ ...input, findings: [] }), {
    summary: 'No findings to review.',
    findings: [],
    feedItems: [],
    notes: [],
  })
})

// The Meta account (act_1234567890): the same kinds and results, an account with `platform: 'meta'` and a
// No return target, changes split `staff` / `platform`, leads (the account's lead actions) as the conversions.
const META = 'act_1234567890'
const PROSPECTING = '200000000000000001'
const RETARGETING = '200000000000000002'
const metaAccount = {
  platform: 'meta',
  customerId: META,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  now: '2026-10-22T05:30:00.000Z',
  accountDate: '2026-10-22',
}
const metaChange = {
  at: '2026-10-21T10:02:00.000Z',
  actor: 'Ana Bell',
  client: null,
  operation: 'UPDATE',
  resourceType: 'AD_SET',
  campaignId: PROSPECTING,
  campaignName: 'Prospecting',
  adGroupId: '200000000000000101',
  text: 'Ad set daily budget 40 → 60 EUR',
  fields: [{ path: 'daily_budget', from: '4000', to: '6000' }],
  movesSpend: true,
}
const metaFinding = (id: string, campaignId: string, patch: Record<string, unknown> = {}) =>
  finding(id, campaignId, {
    key: `conversion-health:${campaignId}`,
    checkKey: 'conversion-health',
    title: 'Clicks but no leads',
    headline: 'Prospecting: clicks at baseline and no leads for 2 days',
    detail: 'Spend 150.00 EUR for 0 leads.',
    evidence: { spend: 150, leads: 0 },
    ...patch,
  })
const metaReview = (findingId: string, patch: Record<string, unknown> = {}) =>
  review(findingId, {
    cause: 'The optimisation event changed on 21 Oct and no leads have come in since.',
    explanation: 'Prospecting spent 150.00 EUR over 2 days with clicks at baseline and no leads, right after the edit.',
    proposedFix: {
      action: 'Check the optimisation event on the ad set',
      target: `Prospecting (${PROSPECTING})`,
      rationale: 'No leads for 2 days since the event changed.',
    },
    ...patch,
  })
const metaAction = {
  label: 'Check Prospecting event',
  action: 'Check the optimisation event on the ad set',
  target: `Prospecting (${PROSPECTING})`,
  rationale: 'No leads for 2 days since the event changed',
}

test('a Meta hourly-triage job: no return target, Meta-made vs staff changes, the Meta knowledge file', () => {
  const job = parseCreateJob({ id: JOB_ID, kind: 'hourly-triage', params: { sweepId: 'c'.repeat(24) } })
  const input = {
    sweep: {
      id: 'c'.repeat(24),
      kind: 'hourly',
      status: 'ok',
      startedAt: '2026-10-22T05:07:00.000Z',
      finishedAt: '2026-10-22T05:08:00.000Z',
      summary: null,
    },
    account: metaAccount,
    findings: [
      metaFinding(F1, PROSPECTING, { why: 'opened' }),
      metaFinding(F2, RETARGETING, {
        key: `frequency:${RETARGETING}`,
        checkKey: 'frequency',
        title: 'Frequency high',
        headline: 'Retargeting: frequency 2.7 over 7 days',
        evidence: { frequency: 2.7 },
        why: 'opened',
      }),
    ],
    omitted: { count: 0, byCheck: {} },
    campaigns: [
      {
        id: PROSPECTING,
        name: 'Prospecting',
        status: 'ACTIVE',
        servingStatus: 'ACTIVE',
        primaryStatus: null,
        primaryStatusReasons: [],
        budgetMicros: null,
        biddingStrategyType: 'LOWEST_COST_WITHOUT_CAP',
        channelType: null,
        role: null,
        today: null,
        scorecard: null,
      },
      {
        id: RETARGETING,
        name: 'Retargeting',
        status: 'ACTIVE',
        servingStatus: 'ACTIVE',
        primaryStatus: null,
        primaryStatusReasons: [],
        budgetMicros: 15000000,
        biddingStrategyType: 'LOWEST_COST_WITHOUT_CAP',
        channelType: null,
        role: null,
        today: null,
        scorecard: null,
      },
    ],
    changes: { staff: [metaChange], platform: [] },
    notes: [],
    lastBrief: null,
    recentAlerts: [],
    feedbackStats,
    lookups,
  }
  const result = {
    summary: 'Prospecting has clicks and no leads since its optimisation event changed; Retargeting frequency is high by design.',
    findings: [
      metaReview(F1),
      metaReview(F2, {
        important: false,
        verdict: 'expected',
        confidence: 0.7,
        cause: 'A small retargeting audience; frequency climbs by design.',
        proposedFix: null,
      }),
    ],
    feedItems: [
      {
        kind: 'alert',
        campaignId: PROSPECTING,
        findingIds: [F1],
        title: 'Prospecting: clicks and no leads for 2 days',
        body: '**No leads for 2 days** at baseline clicks, since the optimisation event changed.',
        actions: [metaAction],
        importance: 'normal',
      },
    ],
    notes: [],
  }
  assert.equal(checkJobResult('hourly-triage', result), null)
  assert.equal(checkJobConsistency('hourly-triage', input, result), null)
  const prompt = buildPrompt({
    kind: 'hourly-triage',
    job: { ...job, status: 'queued' } as unknown as Job,
    task: TASKS['hourly-triage']!,
    data: input,
  })
  assert.match(prompt, /split into `staff` and `platform`/)
  assert.match(prompt, /return is not measured/)
  assert.doesNotMatch(prompt.slice(0, prompt.indexOf('<job-data>')), /account\.target\.value|target cost per lead/)
  assert.match(prompt, /`leadActions`/)
  assert.match(prompt, /`knowledge\/data-sources\/meta-ads\.md`/)
  assert.match(prompt, /Meta Ads read operations/)
  assert.doesNotMatch(prompt.slice(0, prompt.indexOf('<job-data>')), /google-ads\.md|GAQL/)
})

test('a Meta daily-review job: the return is unknown, customerId in the params', () => {
  const job = parseCreateJob({ id: JOB_ID, kind: 'daily-review', params: { date: '2026-10-22', customerId: META } })
  assert.deepEqual(job.params, { date: '2026-10-22', customerId: META })
  const metaRow = (campaignId: string, campaignName: string, spend: number, conversions: number) => ({
    campaignId,
    campaignName,
    channelType: null,
    spend,
    clicks: Math.round(spend / 0.6),
    conversions,
    cpc: 0.6,
    cpa: conversions > 0 ? Math.round((spend / conversions) * 100) / 100 : null,
    impressionShare: null,
  })
  const input = {
    kind: 'daily',
    date: '2026-10-20',
    account: metaAccount,
    figures: {
      from: '2026-10-14',
      to: '2026-10-20',
      spend: 838,
      clicks: 1397,
      conversions: 35,
      cpc: 0.6,
      cpa: 23.94,
    },
    campaigns: [metaRow(PROSPECTING, 'Prospecting', 628, 20), metaRow(RETARGETING, 'Retargeting', 210, 15)],
    findings: [metaFinding(F1, PROSPECTING)],
    signalCounts: [{ checkKey: 'frequency', severity: 'warn', count: 1 }],
    changes: {
      staff: [metaChange],
      platform: [
        {
          ...metaChange,
          at: '2026-10-19T03:00:00.000Z',
          actor: 'Meta',
          text: 'Ad set entered learning phase',
          fields: [],
          movesSpend: false,
        },
      ],
    },
    previous: null,
    notes: [],
    openAlerts: [],
    feedbackStats,
    lookups,
  }
  const result = {
    findings: [metaReview(F1)],
    feedItems: [
      {
        kind: 'brief',
        campaignId: null,
        findingIds: [],
        title: 'Week to 20 Oct: 35 leads at 23.94 EUR; the return is unknown, Prospecting stopped converting',
        actions: [metaAction],
        importance: 'normal',
      },
    ],
    report: {
      noticing: ['Retargeting brings leads at 14.00 EUR.', 'Prospecting costs 31.40 EUR a lead at frequency 2.9.'],
      fyi: ['Meta put the Prospecting ad set back into learning on 19 Oct after the budget edit.'],
      watchlist: [
        { campaignId: PROSPECTING, concern: 'spend-no-conversions', level: 'act', reason: 'No leads for 2 days', value: 150, reference: 0 },
      ],
      campaigns: [
        { campaignId: PROSPECTING, read: 'No leads since the event changed: check it.' },
        { campaignId: RETARGETING, read: 'CPL 14.00 EUR, return unknown.' },
      ],
      changes: ['21 Oct, Ana Bell: Prospecting ad set budget 40 → 60 EUR (spend-moving, restarted learning).'],
    },
    notes: [],
  }
  assert.equal(checkJobResult('daily-review', result), null)
  assert.equal(checkJobConsistency('daily-review', input, result), null)
  const prompt = buildPrompt({
    kind: 'daily-review',
    job: { ...job, status: 'queued' } as unknown as Job,
    task: TASKS['daily-review']!,
    data: input,
  })
  assert.match(prompt, /^You are running as an unattended job \(kind: daily-review, date 2026-10-22, customerId act_1234567890\)\./)
  assert.match(prompt, /the return is not measured here/)
  assert.doesNotMatch(prompt.slice(0, prompt.indexOf('<job-data>')), /judge CPA against the target/)
  assert.match(prompt, /so Meta has attributed the leads/)
  assert.match(prompt, /split into `staff` and `platform`/)
  assert.match(prompt, /`knowledge\/data-sources\/meta-ads\.md`/)
  assert.doesNotMatch(prompt.slice(0, prompt.indexOf('<job-data>')), /judge CPA by return|google-ads\.md/)
})
