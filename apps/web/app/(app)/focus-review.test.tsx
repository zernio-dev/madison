// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { madisonConfig } from '@madison/core/madison/config';
import { decideTriage } from '@madison/core/madison/decide-triage';
import { detectUserRules } from '@madison/core/madison/detectors/detect-user-rules';
import { toProblem } from '@madison/core/madison/feed/map-rows';
import type { AgentJobRow, DetectorContext, FindingRow, ReviewRow, UserRuleState } from '@madison/core/madison/types';

import { focusRows } from './focus-rows';
import { FocusList } from './FocusList';

vi.mock('./ask-madison', () => ({ useAskMadison: () => vi.fn(), problemAsk: vi.fn(), feedItemAsk: vi.fn() }));
vi.mock('./use-moment', () => ({ useMoment: () => (iso: string) => iso }));

const NOW = new Date('2026-12-20T10:00:00.000Z');

/** One rule of a person with an open alert on each campaign, as the hourly sweep reads it from Zernio. */
const RULE: UserRuleState = {
  ruleId: 'rule-11',
  name: '11 - (Google) Low return',
  level: 'campaign',
  changes: [],
  openAlerts: ['Bike bags', 'Helmets', 'Locks', 'Lights', 'Pumps'].map((name, at) => ({
    objectId: String(at),
    objectName: name,
    campaignId: String(at),
    campaignName: name,
    severity: 'warning',
    openedAt: '2026-12-20T09:00:00.000Z',
    matched: true,
    conditions: [{ metric: 'roas', window: '8_to_2_days_ago', op: '<', of: 'value', expected: 1, actual: 0.02 }],
  })) as UserRuleState['openAlerts'],
};

/** The rows of the database after the first sweep: the same for a self-hosted Madison and for the cloud. */
const FOUND = detectUserRules.detect({ 'user-rules': [RULE] }, {} as DetectorContext).map(
  (finding, at) =>
    ({
      ...finding,
      id: `finding-${at}`,
      workspaceId: 'w',
      customerId: madisonConfig().customerId,
      state: 'open',
      occurrences: 1,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      snoozedUntil: null,
      resolvedAt: null,
      ackedBy: null,
    }) as unknown as FindingRow,
);

/** What Madison's review of a finding stores (the job `hourly-triage`). */
const reviewOf = (finding: FindingRow, proposedFix: ReviewRow['proposedFix']) =>
  ({
    id: `review-${finding.id}`,
    findingId: finding.id,
    findingSeverity: finding.severity,
    important: true,
    verdict: 'real',
    confidence: 0.9,
    cause: 'The budget went up and the sales did not.',
    explanation: 'It spent more for the same sales.',
    proposedFix,
    createdAt: NOW,
    updatedAt: NOW,
  }) as unknown as ReviewRow;
const FIX = { action: 'Lower daily budget 130 to 56.25 EUR', target: 'Bike bags', rationale: 'It returns 0.02 for each euro.' };

/** The card on the screen for these rows and reviews: the title and the button of each row. */
function screenOf(reviews: Map<string, ReviewRow>) {
  const problems = FOUND.map((row) => toProblem({ row, review: reviews.get(row.id) ?? null, now: NOW }));
  render(
    <FocusList
      rows={focusRows({ problems, reports: [] })}
      severity={null}
      total={problems.length}
      now={NOW.toISOString()}
      empty={{ checked: true, only: null }}
      onOpenProblem={vi.fn()}
      onOpenReport={vi.fn()}
      onClearSeverity={vi.fn()}
      onOpenSignals={vi.fn()}
    />,
  );
  const shown = screen.getAllByRole('listitem').map((row) => row.textContent ?? '');
  cleanup();
  return shown;
}

const gate = (jobs: Partial<AgentJobRow>[], opened: boolean) =>
  decideTriage({
    live: FOUND as never,
    changed: opened ? FOUND.map(({ id }) => ({ findingId: id, type: 'opened' as const })) : [],
    jobs: jobs.map((job) => ({
      requestedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      candidates: FOUND.map(({ id, evidence, severity }) => ({ findingId: id, evidence, severity, why: 'opened' })),
      ...job,
    })) as AgentJobRow[],
    now: NOW,
    config: madisonConfig(),
  });

afterEach(cleanup);

describe('a row of Monitoring with and without a review of Madison', () => {
  it('has the problem and Ask Madison while no review is stored, and the fix and Fix with Madison after one', () => {
    const before = screenOf(new Map());
    for (const row of before) {
      expect(row).toContain('Ask Madison');
      expect(row).not.toContain('Fix with Madison');
    }
    const after = screenOf(new Map([[FOUND[4]!.id, reviewOf(FOUND[4]!, FIX)]]));
    // The row with a fix also moves to the top.
    expect(after[0]).toContain('Lower daily budget 130 to 56.25 EUR');
    expect(after[0]).toContain('Fix with Madison');
    expect(after[1]).toContain('Ask Madison');
  });

  it('keeps the problem and Ask Madison after a review that proposes no fix', () => {
    const rows = screenOf(new Map(FOUND.map((row) => [row.id, reviewOf(row, null)])));
    for (const row of rows) expect(row).toContain('Ask Madison');
  });

  it('asks for the review of a rule alert at the sweep that finds it, and not again for a day when that job failed', () => {
    expect(gate([], true).candidates).toHaveLength(5);
    expect(gate([{ status: 'not-accepted' }], false).candidates).toHaveLength(5);
    for (const status of ['requested', 'failed'] as const) expect(gate([{ status }], false).candidates).toHaveLength(0);
    const yesterday = new Date(NOW.getTime() - 25 * 60 * 60 * 1000);
    expect(gate([{ status: 'failed', requestedAt: yesterday }], false).candidates).toHaveLength(5);
  });
});
