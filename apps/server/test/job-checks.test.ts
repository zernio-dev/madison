import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkJobConsistency } from '../src/job-checks.ts'

const input = {
  findings: [
    { id: 'f1', scope: { campaignId: 'c1' }, changedThisSweep: 'opened', openAlert: null },
    {
      id: 'f2',
      scope: { campaignId: 'c1' },
      changedThisSweep: null,
      openAlert: { feedItemId: 'x', verdict: 'real', publishedAt: '2026-10-17T08:00:00Z' },
    },
    {
      id: 'f3',
      scope: { campaignId: 'c2' },
      changedThisSweep: 'escalated',
      openAlert: { feedItemId: 'y', verdict: 'real', publishedAt: '2026-10-17T08:00:00Z' },
    },
    { id: 'f4', scope: {}, changedThisSweep: null, openAlert: null },
  ],
  campaigns: [
    { id: 'c1', name: 'Brand' },
    { id: 'c2', name: 'Generic' },
  ],
}
type Row = Record<string, unknown>
const review = (findingId: string, patch: Row = {}): Row => ({
  findingId,
  important: true,
  verdict: 'real',
  confidence: 0.9,
  cause: 'c',
  explanation: 'e',
  proposedFix: null,
  ...patch,
})
const alert = (findingIds: string[], patch: Row = {}): Row => ({
  kind: 'alert',
  campaignId: 'c1',
  findingIds,
  title: 't',
  body: 'b',
  actions: [],
  importance: 'high',
  ...patch,
})
const result = (patch: Row = {}): Row => ({ summary: 's', findings: [], feedItems: [], notes: [], ...patch })
const check = (r: Row, i: unknown = input) => checkJobConsistency('hourly-triage', i, r)
const fails = (r: Row, re: RegExp, i: unknown = input) => assert.match(check(r, i) ?? '', re)

test('empty and complete results pass; kinds without rules pass', () => {
  assert.equal(check(result()), null)
  assert.equal(
    check(
      result({
        findings: [review('f1'), review('f2', { important: false, verdict: 'noise' }), review('f3')],
        feedItems: [alert(['f1']), alert(['f3'], { campaignId: 'c2' })],
        notes: [
          { campaignId: 'c1', note: 'n' },
          { campaignId: 'c2', note: 'n' },
        ],
      }),
    ),
    null,
  )
  assert.equal(checkJobConsistency('unknown', input, {}), null)
})

test('every reviewed finding is in the input, once', () => {
  assert.equal(check(result({ findings: [review('f1')] })), null)
  fails(result({ findings: [review('f9')] }), /findings\[0\].*f9 is not in the input/)
  fails(result({ findings: [review('f1'), review('f2'), review('f1')] }), /findings\[2\].*f1 is reviewed twice/)
  fails(result({ findings: [review('f1')] }), /not in the input/, {})
  fails(result({ findings: [review('f1')] }), /not in the input/, null)
  fails(result({ findings: [review('f1')] }), /not in the input/, { findings: 'f1' })
})

test('feed items are alerts', () => {
  fails(result({ findings: [review('f1')], feedItems: [alert(['f1'], { kind: 'brief' })] }), /feedItems\[0\].*kind must be alert/)
})

test('an alert points at findings reviewed important in the same result', () => {
  fails(result({ findings: [review('f1')], feedItems: [alert([])] }), /feedItems\[0\].*at least one findingId/)
  fails(result({ findings: [review('f1')], feedItems: [alert(['f2'])] }), /feedItems\[0\].*f2 is not reviewed in this result/)
  fails(
    result({ findings: [review('f1', { important: false })], feedItems: [alert(['f1'])] }),
    /feedItems\[0\].*f1 is not reviewed as important/,
  )
  fails(
    result({ findings: [review('f1'), review('f2', { important: false, verdict: 'noise' })], feedItems: [alert(['f1', 'f2'])] }),
    /f2 is not reviewed as important/,
  )
  fails(result({ feedItems: [alert(['f9'])] }), /f9 is not reviewed/)
})

test('an alert covers one condition: its findings are on its campaign', () => {
  assert.equal(check(result({ findings: [review('f1'), review('f2')], feedItems: [alert(['f1', 'f2'])] })), null)
  fails(
    result({ findings: [review('f1'), review('f3')], feedItems: [alert(['f1', 'f3'])] }),
    /feedItems\[0\]: finding f3 is on campaign c2, not c1/,
  )
  fails(result({ findings: [review('f3')], feedItems: [alert(['f3'])] }), /f3 is on campaign c2, not c1/)
  // An account-level finding, or an alert without a campaign, is not tied to one.
  assert.equal(check(result({ findings: [review('f4')], feedItems: [alert(['f4'])] })), null)
  assert.equal(check(result({ findings: [review('f3')], feedItems: [alert(['f3'], { campaignId: null })] })), null)
})

test('an alert may be sent again for a finding whose alert stands: the app rewrites it by signal', () => {
  assert.equal(check(result({ findings: [review('f2')], feedItems: [alert(['f2'])] })), null)
  assert.equal(check(result({ findings: [review('f2', { verdict: 'expected' })], feedItems: [alert(['f2'])] })), null)
  assert.equal(check(result({ findings: [review('f3')], feedItems: [alert(['f3'], { campaignId: 'c2' })] })), null)
})

test('notes on campaigns outside the input are dropped; one note per campaign', () => {
  assert.equal(check(result({ notes: [{ campaignId: 'c1', note: 'n' }] })), null)
  const dropped = result({ notes: [{ campaignId: 'c9', note: 'n' }] })
  assert.equal(check(dropped), null)
  assert.deepEqual(dropped.notes, [])
  fails(
    result({
      notes: [
        { campaignId: 'c1', note: 'a' },
        { campaignId: 'c2', note: 'b' },
        { campaignId: 'c1', note: 'c' },
      ],
    }),
    /notes\[2\].*c1 is noted twice/,
  )
  const noCampaigns = result({ notes: [{ campaignId: 'c1', note: 'n' }] })
  assert.equal(check(noCampaigns, { findings: [], campaigns: null }), null)
  assert.deepEqual(noCampaigns.notes, [])
})

// ---- daily-review

const daily = {
  findings: [
    { id: 'f1', scope: { campaignId: 'c1' }, changedThisSweep: null },
    { id: 'f2', scope: { campaignId: 'c1' }, changedThisSweep: null },
    { id: 'f3', scope: { campaignId: 'c2' }, changedThisSweep: 'escalated' },
  ],
  campaigns: [{ campaignId: 'c1' }, { campaignId: 'c2' }],
  changes: { staff: [{ id: 's1' }], google: [{ id: 'g1' }] },
  openAlerts: [{ feedItemId: 'x', findingIds: ['f2', 'f3'], verdict: 'real' }],
}
const item = (kind: string, patch: Row = {}): Row => ({
  kind,
  campaignId: null,
  findingIds: [],
  title: 't',
  actions: [],
  importance: 'normal',
  ...patch,
})
const watch = (campaignId: string): Row => ({ campaignId, concern: 'cpa', level: 'watch', reason: 'r', value: null, reference: null })
const report = (patch: Row = {}): Row => ({ noticing: [], fyi: [], watchlist: [], campaigns: [], changes: [], ...patch })
const dres = (patch: Row = {}): Row => ({ findings: [], feedItems: [item('brief')], report: report(), notes: [], ...patch })
const dcheck = (r: Row, i: unknown = daily) => checkJobConsistency('daily-review', i, r)
const dfails = (r: Row, re: RegExp, i: unknown = daily) => assert.match(dcheck(r, i) ?? '', re)

test('daily: a complete result passes', () => {
  assert.equal(dcheck(dres()), null)
  assert.equal(
    dcheck(
      dres({
        findings: [review('f1'), review('f2', { verdict: 'expected' }), review('f3')],
        feedItems: [item('brief'), alert(['f1']), alert(['f2']), alert(['f3'], { campaignId: 'c2' })],
        report: report({
          watchlist: [watch('c1'), watch('c2')],
          campaigns: [
            { campaignId: 'c1', read: 'r' },
            { campaignId: 'c2', read: 'r' },
          ],
        }),
        notes: [
          { campaignId: 'c1', note: 'n' },
          { campaignId: 'c2', note: 'n' },
        ],
      }),
    ),
    null,
  )
  // No digest is asked for whatever Google changed, and the report may be left empty.
  assert.equal(dcheck({ findings: [], feedItems: [item('brief')], notes: [] }), null)
})

test('daily: exactly one brief', () => {
  dfails(dres({ feedItems: [] }), /exactly one brief, got 0/)
  dfails(dres({ feedItems: [item('brief'), item('brief')] }), /exactly one brief, got 2/)
  dfails(dres({ findings: [review('f1')], feedItems: [alert(['f1'])] }), /exactly one brief, got 0/)
})

test('daily: feed item kinds and alerts follow the hourly rule', () => {
  dfails(dres({ feedItems: [item('brief'), item('digest')] }), /feedItems\[1\]: kind must be brief or alert/)
  dfails(dres({ feedItems: [item('brief'), item('weekly')] }), /feedItems\[1\]: kind must be brief or alert/)
  dfails(dres({ feedItems: [item('brief'), alert([])] }), /feedItems\[1\]: an alert needs at least one findingId/)
  dfails(dres({ feedItems: [item('brief'), alert(['f1'])] }), /f1 is not reviewed in this result/)
  dfails(
    dres({ findings: [review('f1', { important: false })], feedItems: [item('brief'), alert(['f1'])] }),
    /f1 is not reviewed as important/,
  )
  dfails(dres({ findings: [review('f1'), review('f3')], feedItems: [item('brief'), alert(['f1', 'f3'])] }), /f3 is on campaign c2, not c1/)
  // A standing alert (through the top-level openAlerts list) may be rewritten.
  assert.equal(dcheck(dres({ findings: [review('f2')], feedItems: [item('brief'), alert(['f2'])] })), null)
  dfails(dres({ findings: [review('f9')] }), /findings\[0\].*f9 is not in the input/)
  dfails(dres({ findings: [review('f1'), review('f1')] }), /reviewed twice/)
})

test('daily: a note on campaign 20000000001, not in the input, is dropped and the result is valid', () => {
  const lines: string[] = []
  const r = dres({
    notes: [
      { campaignId: '20000000001', note: 'Paused since 12 Oct.' },
      { campaignId: 'c1', note: 'n' },
    ],
  })
  assert.equal(
    checkJobConsistency('daily-review', daily, r, (m) => lines.push(m)),
    null,
  )
  assert.deepEqual(r.notes, [{ campaignId: 'c1', note: 'n' }])
  assert.deepEqual(lines, ['notes[0]: dropped, campaign 20000000001 is not in the input'])
})

test('daily: watchlist entries and campaign reads on unknown campaigns are dropped; duplicates fail', () => {
  const lines: string[] = []
  const r = dres({
    report: report({
      watchlist: [watch('c9'), watch('c1')],
      campaigns: [
        { campaignId: 'c1', read: 'r' },
        { campaignId: 'c8', read: 'r' },
      ],
    }),
  })
  assert.equal(
    checkJobConsistency('daily-review', daily, r, (m) => lines.push(m)),
    null,
  )
  assert.deepEqual((r.report as Row).watchlist, [watch('c1')])
  assert.deepEqual((r.report as Row).campaigns, [{ campaignId: 'c1', read: 'r' }])
  assert.deepEqual(lines, [
    'report.watchlist[0]: dropped, campaign c9 is not in the input',
    'report.campaigns[1]: dropped, campaign c8 is not in the input',
  ])
  dfails(
    dres({ report: report({ watchlist: [watch('c1'), watch('c2'), watch('c1')] }) }),
    /report\.watchlist\[2\]: campaign c1 is listed twice/,
  )
  dfails(
    dres({
      report: report({
        campaigns: [
          { campaignId: 'c1', read: 'r' },
          { campaignId: 'c1', read: 's' },
        ],
      }),
    }),
    /report\.campaigns\[1\]: campaign c1 is read twice/,
  )
  dfails(
    dres({
      notes: [
        { campaignId: 'c1', note: 'n' },
        { campaignId: 'c1', note: 'm' },
      ],
    }),
    /noted twice/,
  )
  // Campaigns may come as campaigns[] with id or campaignId.
  assert.equal(
    dcheck(
      dres({
        report: report({ watchlist: [watch('c5')], campaigns: [{ campaignId: 'c6', read: 'r' }] }),
        notes: [{ campaignId: 'c6', note: 'n' }],
      }),
      { ...daily, campaigns: [{ id: 'c5' }, { campaignId: 'c6' }] },
    ),
    null,
  )
})

// ---- weekly-review

const weekly = {
  campaigns: [
    { campaignId: 'c1', campaignName: 'Brand' },
    { campaignId: 'c2', campaignName: 'Generic' },
  ],
  figures: null,
}
const wres = (patch: Row = {}): Row => ({
  feedItem: item('weekly'),
  report: { noticing: [], fyi: [], campaigns: [], changes: [] },
  notes: [],
  ...patch,
})
const wreport = (patch: Row): Row => ({ ...wres(), report: { ...(wres().report as Row), ...patch } })
const wcheck = (r: Row, i: unknown = weekly) => checkJobConsistency('weekly-review', i, r)
const wfails = (r: Row, re: RegExp) => assert.match(wcheck(r) ?? '', re)

test('weekly: the campaign reads and the notes name input campaigns once', () => {
  assert.equal(wcheck(wres()), null)
  assert.equal(
    wcheck(
      wreport({
        campaigns: [
          { campaignId: 'c1', read: 'r' },
          { campaignId: 'c2', read: 'r' },
        ],
      }),
    ),
    null,
  )
  const unknownRead = wreport({ campaigns: [{ campaignId: 'c9', read: 'r' }] })
  assert.equal(wcheck(unknownRead), null)
  assert.deepEqual((unknownRead.report as Row).campaigns, [])
  wfails(
    wreport({
      campaigns: [
        { campaignId: 'c1', read: 'r' },
        { campaignId: 'c1', read: 's' },
      ],
    }),
    /report\.campaigns\[1\]: campaign c1 is read twice/,
  )
  assert.equal(wcheck(wres({ notes: [{ campaignId: 'c1', note: 'n' }] })), null)
  const unknownNote = wres({ notes: [{ campaignId: 'c9', note: 'n' }] })
  assert.equal(wcheck(unknownNote), null)
  assert.deepEqual(unknownNote.notes, [])
  wfails(
    wres({
      notes: [
        { campaignId: 'c1', note: 'n' },
        { campaignId: 'c1', note: 'm' },
      ],
    }),
    /noted twice/,
  )
  // A report without the fields at all is left to the schema.
  assert.equal(wcheck({ feedItem: item('weekly'), notes: [] }), null)
})

test('keyword-audit: unknown campaigns dropped from the notes, a campaign noted twice fails, an item reviewed twice keeps its first verdict', () => {
  const input = { campaigns: [{ campaignId: 'c1' }], items: [{ id: 'i1' }] }
  const item = (itemId: string, verdict: string) => ({ itemId, verdict, reason: 'r', lostAmount: null, action: null })
  const result: Row = {
    summary: 's',
    lostAmount: null,
    notes: [
      { campaignId: 'c1', note: 'x' },
      { campaignId: 'c9', note: 'y' },
    ],
    items: [item('i1', 'mistake'), item('i1', 'fine'), item('i2', 'watch')],
    proposals: [],
  }
  assert.equal(checkJobConsistency('keyword-audit', input, result), null)
  assert.deepEqual(
    (result.notes as Row[]).map((c) => c.campaignId),
    ['c1'],
  )
  assert.deepEqual(
    (result.items as Row[]).map((i) => [i.itemId, i.verdict]),
    [
      ['i1', 'mistake'],
      ['i2', 'watch'],
    ],
  )
  const twice: Row = {
    ...result,
    notes: [
      { campaignId: 'c1', note: 'x' },
      { campaignId: 'c1', note: 'y' },
    ],
  }
  assert.match(checkJobConsistency('keyword-audit', input, twice)!, /notes\[1\]: campaign c1 is noted twice/)
})

test('the removed proposals kind has no rules left: its result is not changed', () => {
  const result: Row = { summary: 's', proposals: [{ title: 'x', headlines: ['y'.repeat(40)] }], skipped: [] }
  assert.equal(checkJobConsistency('proposals', { inputs: [] }, result), null)
  assert.deepEqual(result, { summary: 's', proposals: [{ title: 'x', headlines: ['y'.repeat(40)] }], skipped: [] })
})
