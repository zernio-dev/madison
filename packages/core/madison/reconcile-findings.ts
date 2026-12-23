import type { BaselineSummary, CheckKey, DetectedFinding, EventDetails, EventType, FindingEvidence, LiveFinding, Severity } from './types';

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, critical: 2 };

interface FindingUpdate {
  id: string;
  set: {
    severity?: Severity;
    state?: 'open' | 'resolved';
    lastSeenAt?: Date;
    occurrences?: number;
    evidence?: FindingEvidence;
    baseline?: BaselineSummary | null;
    title?: string;
    scope?: DetectedFinding['scope'];
    resolvedAt?: Date | null;
    snoozedUntil?: Date | null;
    ackedBy?: string | null;
  };
}

interface PlanEvent {
  /** Set for findings that exist already; `findingKey` names a row of `inserts` instead. */
  findingId?: string;
  findingKey?: string;
  type: EventType;
  severity: Severity;
  campaignId: string | null;
  adGroupId: string | null;
  details: EventDetails | null;
}

/**
 * What the next sweep must remember: a finding key -> ISO time of the sweep that first detected it (the next consecutive detection opens it),
 * and `miss:<finding key>` -> how many consecutive sweeps a live condition went undetected.
 */
export type PendingFindings = Record<string, string>;

const MISS_PREFIX = 'miss:';

/** A condition that resolved and may come back as the same row. */
export type ResolvedFinding = LiveFinding & { resolvedAt: Date };

const scopeOf = ({ scope }: Pick<DetectedFinding, 'scope'>) => ({
  campaignId: scope.campaignId ?? null,
  adGroupId: scope.adGroupId ?? null,
});

export interface ReconcilePlan {
  inserts: DetectedFinding[];
  updates: FindingUpdate[];
  events: PlanEvent[];
  counts: { opened: number; escalated: number; resolved: number; refreshed: number };
  /** What to store as the pending findings after this sweep. */
  pending: PendingFindings;
}

function dedupeByKey(detected: DetectedFinding[]): Map<string, DetectedFinding> {
  const byKey = new Map<string, DetectedFinding>();
  for (const finding of detected) {
    const existing = byKey.get(finding.key);
    if (!existing || SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.severity]) byKey.set(finding.key, finding);
  }
  return byKey;
}

function refreshOf({ live, finding, now }: { live: LiveFinding; finding: DetectedFinding; now: Date }): FindingUpdate['set'] {
  const seen = { lastSeenAt: now, occurrences: live.occurrences + 1 };
  return finding.keepsReading
    ? seen
    : { ...seen, evidence: finding.evidence, baseline: finding.baseline, title: finding.title, scope: finding.scope };
}

function reconcileDetected({
  live,
  finding,
  now,
  plan,
}: {
  live: LiveFinding;
  finding: DetectedFinding;
  now: Date;
  plan: ReconcilePlan;
}): void {
  const refresh = refreshOf({ live, finding, now });
  const higher = SEVERITY_RANK[finding.severity] > SEVERITY_RANK[live.severity];
  if (finding.strength === 'open' && higher) {
    plan.updates.push({ id: live.id, set: { ...refresh, severity: finding.severity, state: 'open', ackedBy: null, snoozedUntil: null } });
    plan.events.push({
      findingId: live.id,
      type: 'escalated',
      severity: finding.severity,
      ...scopeOf(finding),
      details: { fromSeverity: live.severity, toSeverity: finding.severity },
    });
    plan.counts.escalated += 1;
    return;
  }
  const lower = SEVERITY_RANK[finding.severity] < SEVERITY_RANK[live.severity];
  plan.updates.push({ id: live.id, set: { ...refresh, ...(finding.strength === 'open' && lower ? { severity: finding.severity } : {}) } });
  plan.counts.refreshed += 1;
}

/** The same row, the same alert key and history, back to open: a condition that resolved moments ago and is detected again. Its old reading is of the time before it resolved, so it never stays. Only the name of the same campaign does, when this sweep has none. */
function revive({
  resolved,
  finding,
  now,
  plan,
}: {
  resolved: ResolvedFinding;
  finding: DetectedFinding;
  now: Date;
  plan: ReconcilePlan;
}): void {
  const scope =
    finding.scope.campaignName === null && finding.scope.campaignId === resolved.scope.campaignId
      ? { ...finding.scope, campaignName: resolved.scope.campaignName }
      : finding.scope;
  const set = {
    ...refreshOf({ live: resolved, finding: { ...finding, scope, keepsReading: false }, now }),
    severity: finding.severity,
    state: 'open' as const,
    resolvedAt: null,
    ackedBy: null,
    snoozedUntil: null,
  };
  plan.updates.push({ id: resolved.id, set });
  plan.events.push({ findingId: resolved.id, type: 'opened', severity: finding.severity, ...scopeOf(finding), details: null });
  plan.counts.opened += 1;
}

function open({ finding, plan }: { finding: DetectedFinding; plan: ReconcilePlan }): void {
  plan.inserts.push(finding);
  if (!finding.openedByChange)
    plan.events.push({ findingKey: finding.key, type: 'opened', severity: finding.severity, ...scopeOf(finding), details: null });
  plan.counts.opened += 1;
}

function resolve({ live, now, plan, reason }: { live: LiveFinding; now: Date; plan: ReconcilePlan; reason: string }): void {
  plan.updates.push({ id: live.id, set: { state: 'resolved', resolvedAt: now, snoozedUntil: null } });
  plan.events.push({ findingId: live.id, type: 'resolved', severity: live.severity, ...scopeOf(live), details: { reason } });
  plan.counts.resolved += 1;
}

function eventExpiresAt({
  event,
  eventTtlMs,
  infoEventTtlMs,
}: {
  event: LiveFinding;
  eventTtlMs: number;
  infoEventTtlMs: number | undefined;
}): number {
  if (event.severity === 'info' && infoEventTtlMs !== undefined) return event.lastSeenAt.getTime() + infoEventTtlMs;
  return event.firstSeenAt.getTime() + eventTtlMs;
}

const missKeyOf = (key: string) => `${MISS_PREFIX}${key}`;

function latestResolvedByKey(resolved: ResolvedFinding[]): Map<string, ResolvedFinding> {
  const byKey = new Map<string, ResolvedFinding>();
  for (const finding of resolved) {
    const known = byKey.get(finding.key);
    if (finding.lifecycle === 'condition' && (!known || finding.resolvedAt > known.resolvedAt)) byKey.set(finding.key, finding);
  }
  return byKey;
}

/**
 * A condition resolves after `resolveAfterMisses` consecutive sweeps of a check that ran without detecting it; a skipped check resolves
 * nothing and does not count as a miss. Events resolve once older than
 * `eventTtlMs`; an info event `infoEventTtlMs` after it was last detected, so one that a newer change refreshes ages from that change. A `hold` finding keeps a live row alive and never opens one. A condition detected again while its row is in
 * `recentlyResolved` revives that row. A new finding of a check in `confirmChecks` below critical waits in `pending` one sweep and opens
 * on the next consecutive detection; pending keys of checks that did not run are kept, the rest are dropped unless detected again.
 * Severity follows the open detections both ways; only an escalation reopens an acked finding.
 */
export function reconcileFindings({
  detected,
  live,
  ranChecks,
  now,
  eventTtlMs,
  infoEventTtlMs,
  resolveAfterMisses,
  missesToResolve = {},
  recentlyResolved = [],
  pending = {},
  confirmChecks = [],
}: {
  detected: DetectedFinding[];
  live: LiveFinding[];
  ranChecks: CheckKey[];
  now: Date;
  eventTtlMs: number;
  /** Absent: an info event lives as long as any other. */
  infoEventTtlMs?: number;
  resolveAfterMisses: number;
  /** Checks that resolve after another number of misses than `resolveAfterMisses`: a rule check at the first, its alert closed. */
  missesToResolve?: Partial<Record<CheckKey, number>>;
  recentlyResolved?: ResolvedFinding[];
  pending?: PendingFindings;
  confirmChecks?: CheckKey[];
}): ReconcilePlan {
  const plan: ReconcilePlan = {
    inserts: [],
    updates: [],
    events: [],
    counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 0 },
    pending: {},
  };
  const liveByKey = new Map(live.map((finding) => [finding.key, finding]));
  const resolvedByKey = latestResolvedByKey(recentlyResolved);
  const ran = new Set<CheckKey>(ranChecks);
  const confirmed = new Set<CheckKey>(confirmChecks);
  for (const finding of dedupeByKey(detected).values()) {
    const existing = liveByKey.get(finding.key);
    if (existing) {
      liveByKey.delete(finding.key);
      reconcileDetected({ live: existing, finding, now, plan });
      continue;
    }
    if (!ran.has(finding.checkKey) || finding.strength === 'hold') continue;
    const resolved = resolvedByKey.get(finding.key);
    if (resolved) {
      revive({ resolved, finding, now, plan });
      continue;
    }
    const waits = confirmed.has(finding.checkKey) && finding.severity !== 'critical' && !(finding.key in pending);
    if (waits) plan.pending[finding.key] = now.toISOString();
    else open({ finding, plan });
  }
  for (const [key, since] of Object.entries(pending)) {
    if (key.startsWith(MISS_PREFIX)) continue;
    const checkKey = key.split(':')[0] as CheckKey;
    if (!ran.has(checkKey) && !liveByKey.has(key)) plan.pending[key] = since;
  }
  for (const stale of liveByKey.values()) {
    if (stale.lifecycle === 'event') {
      if (eventExpiresAt({ event: stale, eventTtlMs, infoEventTtlMs }) <= now.getTime())
        resolve({ live: stale, now, plan, reason: 'expired' });
      continue;
    }
    const missKey = missKeyOf(stale.key);
    if (!ran.has(stale.checkKey)) {
      if (missKey in pending) plan.pending[missKey] = pending[missKey];
      continue;
    }
    const misses = Number(pending[missKey] ?? 0) + 1;
    if (misses >= (missesToResolve[stale.checkKey] ?? resolveAfterMisses))
      resolve({ live: stale, now, plan, reason: 'no longer detected' });
    else plan.pending[missKey] = String(misses);
  }
  return plan;
}
