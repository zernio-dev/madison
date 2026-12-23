import type { CampaignStatusEvent, DetectedFinding, Detector, DetectorContext, Severity } from '../types';

const DISAPPROVAL_REASONS = new Set([
  'HAS_ADS_DISAPPROVED',
  'HAS_ADS_LIMITED_BY_POLICY',
  'LEAD_FORM_EXTENSION_DISAPPROVED',
  'CALL_EXTENSION_DISAPPROVED',
]);
const DELIVERABLE_PRIMARY_STATUSES = new Set(['ELIGIBLE', 'LIMITED']);

/** Google stopped serving it and nobody paused, ended or removed it: what the old serving status SUSPENDED meant. */
const stoppedByGoogle = ({ status, previousStatus }: CampaignStatusEvent) =>
  status === 'NOT_ELIGIBLE' && DELIVERABLE_PRIMARY_STATUSES.has(previousStatus);
const gainedDisapproval = ({ reasons, previousReasons }: CampaignStatusEvent) =>
  reasons.some((reason) => DISAPPROVAL_REASONS.has(reason) && !previousReasons.includes(reason));
const isEligibilityChurn = ({ status, previousStatus }: CampaignStatusEvent) =>
  DELIVERABLE_PRIMARY_STATUSES.has(previousStatus) && DELIVERABLE_PRIMARY_STATUSES.has(status);

function googleSeverityOf({ event, staffChanged }: { event: CampaignStatusEvent; staffChanged: boolean }): Severity {
  if (gainedDisapproval(event)) return 'critical';
  if (stoppedByGoogle(event) && !staffChanged) return 'critical';
  if (staffChanged || event.status === event.previousStatus || isEligibilityChurn(event)) return 'info';
  return 'warn';
}

/** Meta effective statuses a campaign cannot deliver from until someone fixes it. */
const META_BLOCKED_STATUSES = new Set(['DISAPPROVED', 'WITH_ISSUES', 'PENDING_BILLING_INFO']);
/** Meta effective statuses that pass on their own: a review, or an edit still being processed. */
const META_PASSING_STATUSES = new Set(['IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED']);

/**
 * Meta's table: a campaign whose effective status turns DISAPPROVED, WITH_ISSUES or PENDING_BILLING_INFO is critical whoever touched it;
 * one staff changed in the last day, under review, or back to ACTIVE is `info`; anything else that stops delivery is `warn`.
 */
function metaSeverityOf({ event, staffChanged }: { event: CampaignStatusEvent; staffChanged: boolean }): Severity {
  if (META_BLOCKED_STATUSES.has(event.status)) return 'critical';
  if (staffChanged || META_PASSING_STATUSES.has(event.status) || event.status === 'ACTIVE') return 'info';
  return 'warn';
}

function severityOf({ event, context }: { event: CampaignStatusEvent; context: DetectorContext }): Severity {
  const staffChanged = context.recentStaffChangedCampaignIds.includes(event.campaignId);
  return context.config.platform === 'meta' ? metaSeverityOf({ event, staffChanged }) : googleSeverityOf({ event, staffChanged });
}

const statusLabel = (context: DetectorContext) => (context.config.platform === 'meta' ? 'effective status' : 'Google status');

const eventKeyOf = (event: CampaignStatusEvent) => `status-flip:campaign:${event.campaignId}:${event.eventId}`;

/**
 * A warn or critical change is its own finding. Info changes share one per campaign, so a campaign whose status moves several times
 * reads once, unless the change already opened its own finding at a higher severity: that one is lowered in place.
 */
function keyOf({ event, severity, context }: { event: CampaignStatusEvent; severity: Severity; context: DetectorContext }): string {
  const eventKey = eventKeyOf(event);
  return severity !== 'info' || context.liveStatusFlipKeys?.includes(eventKey) ? eventKey : `status-flip:campaign:${event.campaignId}`;
}

function findingOf({ event, context }: { event: CampaignStatusEvent; context: DetectorContext }): DetectedFinding {
  const name = event.campaignName ?? event.campaignId;
  const severity = severityOf({ event, context });
  return {
    key: keyOf({ event, severity, context }),
    checkKey: 'status-flip',
    lifecycle: 'event',
    severity,
    strength: 'open',
    title:
      event.status === event.previousStatus
        ? `${name} ${statusLabel(context)} reasons changed`
        : `${name} ${statusLabel(context)} went ${event.previousStatus} → ${event.status}`,
    scope: { campaignId: event.campaignId, campaignName: name },
    evidence: {
      field: 'primaryStatus',
      from: event.previousStatus,
      to: event.status,
      reasons: event.reasons.length ? event.reasons.join(', ') : null,
      previousReasons: event.previousReasons.length ? event.previousReasons.join(', ') : null,
      at: event.at,
    },
    baseline: null,
  };
}

/** Of the changes that share a finding, the latest is the one it shows. */
function latestPerKey(findings: DetectedFinding[]): DetectedFinding[] {
  const byKey = new Map<string, DetectedFinding>();
  for (const finding of findings) {
    const kept = byKey.get(finding.key);
    if (!kept || String(finding.evidence.at) > String(kept.evidence.at)) byKey.set(finding.key, finding);
  }
  return [...byKey.values()];
}

/**
 * Each change of a campaign's platform status (Google's reasons included) the `campaign.status_changed` automation recorded. It is
 * critical only when the campaign gained a policy disapproval reason, Google made a serving campaign not eligible, or Meta blocked it; on a campaign someone on staff changed in
 * the last day, or between ELIGIBLE and LIMITED, it is `info`.
 */
export const detectStatusFlip: Detector = {
  key: 'status-flip',
  kind: 'hourly',
  needs: ['status-events'],
  detect(inputs, context) {
    return latestPerKey((inputs['status-events'] ?? []).map((event) => findingOf({ event, context })));
  },
};
