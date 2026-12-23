import { describe, expect, it } from 'vitest';
import { detectStatusFlip } from '../detectors/detect-status-flip';
import type { CampaignStatusEvent } from '../types';
import { context, statusEvent } from './fixtures';

const detect = (events: Array<Partial<CampaignStatusEvent>>, staff: string[] = [], liveStatusFlipKeys: string[] = []) =>
  detectStatusFlip.detect(
    { 'status-events': events.map(statusEvent) },
    context({ recentStaffChangedCampaignIds: staff, liveStatusFlipKeys }),
  );
const severities = (events: Array<Partial<CampaignStatusEvent>>, staff?: string[]) =>
  detect(events, staff).map((finding) => finding.severity);

describe('detectStatusFlip', () => {
  it('reports nothing without recorded status changes', () => {
    expect(detectStatusFlip.detect({ 'status-events': [] }, context())).toEqual([]);
  });

  it('opens one event finding per recorded change, keyed on the event so a later flip back is its own finding', () => {
    const [finding] = detect([{ previousStatus: 'ELIGIBLE', status: 'PAUSED', eventId: 'e1' }]);
    expect(finding).toMatchObject({
      key: 'status-flip:campaign:c1:e1',
      checkKey: 'status-flip',
      lifecycle: 'event',
      severity: 'warn',
      title: 'Brand Google status went ELIGIBLE → PAUSED',
      evidence: { field: 'primaryStatus', from: 'ELIGIBLE', to: 'PAUSED', reasons: null },
    });
  });

  it('gives a campaign one info finding however often its status moves, showing the latest change', () => {
    const churn = [
      { eventId: 'e3', at: '2026-10-08T09:00:00.000Z', previousStatus: 'ELIGIBLE', status: 'LIMITED' },
      { eventId: 'e1', at: '2026-10-08T07:00:00.000Z', previousStatus: 'ELIGIBLE', status: 'LIMITED' },
      { eventId: 'e4', at: '2026-10-08T10:00:00.000Z', previousStatus: 'LIMITED', status: 'ELIGIBLE' },
      { eventId: 'e2', at: '2026-10-08T08:00:00.000Z', previousStatus: 'LIMITED', status: 'ELIGIBLE' },
    ];
    expect(detect(churn)).toEqual([
      expect.objectContaining({
        key: 'status-flip:campaign:c1',
        severity: 'info',
        evidence: expect.objectContaining({ from: 'LIMITED', to: 'ELIGIBLE', at: '2026-10-08T10:00:00.000Z' }),
      }),
    ]);
    expect(detect([churn[0], { ...churn[1], campaignId: 'c2' }]).map(({ key }) => key)).toEqual([
      'status-flip:campaign:c1',
      'status-flip:campaign:c2',
    ]);
  });

  it("keeps warn and critical changes apart from the campaign's info finding, each on its own event", () => {
    const keys = detect([
      { eventId: 'e1', previousStatus: 'ELIGIBLE', status: 'LIMITED' },
      { eventId: 'e2', previousStatus: 'ELIGIBLE', status: 'PAUSED' },
      { eventId: 'e3', previousStatus: 'ELIGIBLE', status: 'NOT_ELIGIBLE', reasons: ['HAS_ADS_DISAPPROVED'] },
    ]).map(({ key, severity }) => [key, severity]);
    expect(keys).toEqual([
      ['status-flip:campaign:c1', 'info'],
      ['status-flip:campaign:c1:e2', 'warn'],
      ['status-flip:campaign:c1:e3', 'critical'],
    ]);
  });

  it('lowers a change in place when it opened its own finding and a staff edit then explains it', () => {
    const paused = { eventId: 'e1', previousStatus: 'ELIGIBLE', status: 'PAUSED' };
    expect(detect([paused], ['c1'], ['status-flip:campaign:c1:e1'])).toEqual([
      expect.objectContaining({ key: 'status-flip:campaign:c1:e1', severity: 'info' }),
    ]);
    expect(detect([paused], ['c1'])).toEqual([expect.objectContaining({ key: 'status-flip:campaign:c1', severity: 'info' })]);
  });

  it('is critical when the campaign gains a policy disapproval reason, even after a staff edit', () => {
    const disapproved = { previousStatus: 'ELIGIBLE', status: 'NOT_ELIGIBLE', reasons: ['HAS_ADS_DISAPPROVED'] };
    expect(severities([disapproved])).toEqual(['critical']);
    expect(severities([disapproved], ['c1'])).toEqual(['critical']);
    expect(severities([{ status: 'LIMITED', reasons: ['HAS_ADS_LIMITED_BY_POLICY'] }])).toEqual(['critical']);
  });

  it('is critical when Google makes a serving campaign not eligible and nobody on staff touched it', () => {
    const stopped = { previousStatus: 'LIMITED', status: 'NOT_ELIGIBLE' };
    expect(severities([stopped])).toEqual(['critical']);
    expect(severities([stopped], ['c1'])).toEqual(['info']);
    expect(severities([{ previousStatus: 'PAUSED', status: 'NOT_ELIGIBLE' }])).toEqual(['warn']);
  });

  it('is info for a reason that was already there, a move between ELIGIBLE and LIMITED, or a staff change', () => {
    expect(
      severities([
        {
          status: 'ELIGIBLE',
          previousStatus: 'ELIGIBLE',
          previousReasons: ['HAS_ADS_DISAPPROVED'],
          reasons: ['BUDGET_CONSTRAINED', 'HAS_ADS_DISAPPROVED'],
        },
      ]),
    ).toEqual(['info']);
    expect(severities([{ previousStatus: 'ELIGIBLE', status: 'LIMITED' }])).toEqual(['info']);
    expect(severities([{ previousStatus: 'ELIGIBLE', status: 'PAUSED' }], ['c1'])).toEqual(['info']);
  });
});
