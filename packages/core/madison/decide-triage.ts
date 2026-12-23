import { USER_RULE_CHECK } from './detectors/detect-user-rules';
import type {
  AgentJobReason,
  AgentJobRow,
  CheckKey,
  FindingEvidence,
  JobCandidate,
  JobOmitted,
  LiveFinding,
  MadisonConfig,
  Severity,
} from './types';

export type TriageChange = { findingId: string; type: 'opened' | 'escalated' };

export interface TriageDecision {
  /** Why the job is worth asking for, the strongest reason among the candidates; null when nothing earned another look. */
  reason: AgentJobReason | null;
  candidates: JobCandidate[];
  /**
   * Old problems that did not fit in the first review of an account that Madison never looked at, because she had no model. The job
   * keeps them as looked at (`leftOut`), so that not one more review follows each hour. They are old again after `staleAfterMs`, and
   * then each has its turn.
   */
  leftOut: JobCandidate[];
  /** The problems that earned a look but did not fit in `maxCandidates`. */
  omitted: JobOmitted;
}

const WHY_PRECEDENCE: JobCandidate['why'][] = ['opened', 'escalated', 'moved', 'stale'];
const SEVERITY_PRECEDENCE: Severity[] = ['critical', 'warn', 'info'];

/** A finding the jobs read as a problem: one of the triage checks, or the alert of a person's own rule, at warn or above. */
export function isTriageProblem({ checkKey, severity }: Pick<LiveFinding, 'checkKey' | 'severity'>, config: MadisonConfig): boolean {
  const checks: readonly CheckKey[] = config.triage.checks;
  return (checkKey === USER_RULE_CHECK || checks.includes(checkKey)) && severity !== 'info';
}

/** Critical before warn, then the most recently seen first. */
export function compareProblems(a: Pick<LiveFinding, 'severity' | 'lastSeenAt'>, b: Pick<LiveFinding, 'severity' | 'lastSeenAt'>): number {
  return (
    SEVERITY_PRECEDENCE.indexOf(a.severity) - SEVERITY_PRECEDENCE.indexOf(b.severity) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime()
  );
}

export function countOmitted(findings: Array<Pick<LiveFinding, 'checkKey'>>): JobOmitted {
  const byCheck: JobOmitted['byCheck'] = {};
  for (const finding of findings) byCheck[finding.checkKey] = (byCheck[finding.checkKey] ?? 0) + 1;
  return { count: findings.length, byCheck };
}

const carried = (job: AgentJobRow, findingId: string) => job.candidates.find((candidate) => candidate.findingId === findingId);

/** The newest job that asked about the finding and was accepted; one agentd refused never looked at it. */
function lastTriage(jobs: AgentJobRow[], findingId: string): { job: AgentJobRow; candidate: JobCandidate } | null {
  for (const job of jobs) {
    if (job.status === 'not-accepted') continue;
    const candidate = carried(job, findingId);
    if (candidate) return { job, candidate };
  }
  return null;
}

type Tolerance = Record<string, number | { relative: number }>;

function movedBeyond({
  current,
  previous,
  tolerance,
}: {
  current: FindingEvidence;
  previous: FindingEvidence;
  tolerance: Tolerance | undefined;
}): boolean {
  if (!tolerance) return false;
  return Object.entries(tolerance).some(([field, allowed]) => {
    const now = current[field];
    const then = previous[field];
    if (typeof now !== 'number' || typeof then !== 'number') return false;
    const limit = typeof allowed === 'number' ? allowed : allowed.relative * Math.abs(then);
    return Math.abs(now - then) > limit;
  });
}

/** The account hour a finding's evidence was taken at, for the checks whose early readings are not worth a look. */
const settled = ({ finding, config }: { finding: LiveFinding; config: MadisonConfig }) => {
  const fromHour: Partial<Record<CheckKey, number>> = config.triage.movesCountFromHour;
  const hour = finding.evidence.hour;
  return typeof hour !== 'number' || hour >= (fromHour[finding.checkKey] ?? 0);
};

function whyOf({
  finding,
  change,
  jobs,
  now,
  config,
}: {
  finding: LiveFinding;
  change: TriageChange['type'] | undefined;
  jobs: AgentJobRow[];
  now: Date;
  config: MadisonConfig;
}): JobCandidate['why'] | null {
  if (change === 'opened' || change === 'escalated') return change;
  // An event never changes, so once looked at it is never moved or stale.
  if (finding.lifecycle === 'event') return null;
  const last = lastTriage(jobs, finding.id);
  const acked = finding.state === 'acked';
  if (!last) return acked ? null : 'stale';
  const tolerances: Partial<Record<CheckKey, Tolerance>> = config.triage.tolerance;
  if (
    settled({ finding, config }) &&
    movedBeyond({ current: finding.evidence, previous: last.candidate.evidence, tolerance: tolerances[finding.checkKey] })
  )
    return 'moved';
  return !acked && last.job.requestedAt.getTime() < now.getTime() - config.triage.staleAfterMs ? 'stale' : null;
}

/**
 * Whether the hourly sweep earned Madison's look: a problem (`isTriageProblem`) opened or escalated, its
 * evidence moved past the check's tolerance since the last job that carried it, or that job is older than `staleAfterMs` (never
 * triaged counts as stale). The candidates come strongest reason first, then critical before warn, then the most recently seen,
 * and the first `maxCandidates` make the job. `jobs` are the recent hourly-triage jobs, newest first; `live` is what is live once
 * the sweep's writes are in.
 */
export function decideTriage({
  live,
  changed,
  jobs,
  now,
  config,
  firstReview = false,
}: {
  live: LiveFinding[];
  changed: TriageChange[];
  jobs: AgentJobRow[];
  now: Date;
  config: MadisonConfig;
  /** The account never had a review that a sweep asked for. Not worked out from `jobs`, which has only the last day. */
  firstReview?: boolean;
}): TriageDecision {
  const changes = new Map(changed.map((change) => [change.findingId, change.type]));
  const chosen: Array<{ finding: LiveFinding; why: JobCandidate['why'] }> = [];
  for (const finding of live) {
    if (!isTriageProblem(finding, config)) continue;
    const why = whyOf({ finding, change: changes.get(finding.id), jobs, now, config });
    if (why) chosen.push({ finding, why });
  }
  chosen.sort((a, b) => WHY_PRECEDENCE.indexOf(a.why) - WHY_PRECEDENCE.indexOf(b.why) || compareProblems(a.finding, b.finding));
  const kept = chosen.slice(0, config.triage.maxCandidates);
  const candidateOf = ({ finding, why }: (typeof chosen)[number]): JobCandidate => ({
    findingId: finding.id,
    severity: finding.severity,
    evidence: finding.evidence,
    why,
  });
  const rest = chosen.slice(config.triage.maxCandidates);
  return {
    reason: kept[0]?.why ?? null,
    candidates: kept.map(candidateOf),
    leftOut: firstReview ? rest.filter(({ why }) => why === 'stale').map((one) => ({ ...candidateOf(one), leftOut: true as const })) : [],
    omitted: countOmitted(rest.map(({ finding }) => finding)),
  };
}
