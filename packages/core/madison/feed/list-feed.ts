import { listAdSetNames } from '@madison/core/ads';
import { getDb } from '@madison/core/db';
import { madisonAccountsOf, type MadisonConfig, type MadisonPlatform } from '../config';
import { listEventScopes } from '../repositories/events.repository';
import { listFindingScopes } from '../repositories/findings.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { findLatestSweepsPerKind } from '../repositories/sweeps.repository';
import { SWEEP_KINDS } from '../schedule';
import { nextRunsNow } from '../setup/next-runs';
import type { CheckStatus, FeedSweep, JobsStatus, SourceFailure, SweepKind, SweepReviewJob } from '../types';
import { describeChecks, describeFailedSources } from './describe-checks';
import { describeScopes, type FeedScopes } from './describe-scopes';
import { readJobsStatus, readLastSweepReviews } from './list-jobs';
import { toFeedSweep } from './map-rows';

export interface FeedResponse {
  status: {
    campaignsWatched: number | null;
    checks: CheckStatus[];
    failedSources: SourceFailure[];
    /** `lastJob` is Madison's latest review of that kind of sweep, the step after the checks. `nextAt` is null when its schedule is off. */
    kinds: Record<SweepKind, { last: FeedSweep | null; nextAt: string | null; running: boolean; lastJob: SweepReviewJob | null }>;
    jobs: JobsStatus;
  };
  scopes: FeedScopes;
  /** The accounts in view. `status`, `timeZone`, `currency` and `customerId` are the first one's: Google when both are. */
  accounts: Array<{ platform: MadisonPlatform; customerId: string; currency: string; timeZone: string; campaignsWatched: number | null }>;
  timeZone: string;
  currency: string;
  customerId: string;
  generatedAt: string;
}

async function readAccount({
  db,
  workspaceId,
  account,
  now,
}: {
  db: ReturnType<typeof getDb>;
  workspaceId: string;
  account: MadisonConfig;
  now: Date;
}) {
  const { customerId } = account;
  const [findingScopes, eventScopes, sweepsPerKind, snapshot, jobs, reviews] = await Promise.all([
    listFindingScopes(db, { workspaceId, customerId }),
    listEventScopes(db, { workspaceId, customerId }),
    findLatestSweepsPerKind(db, { workspaceId, customerId }),
    findLatestSnapshot(db, { workspaceId, customerId }),
    readJobsStatus(db, { workspaceId, customerId, now }),
    readLastSweepReviews(db, { workspaceId, customerId }),
  ]);
  const scopeRows = [...findingScopes, ...eventScopes];
  const named = new Set(scopeRows.flatMap((row) => (row.adGroupId && row.adGroupName ? [row.adGroupId] : [])));
  const unnamedAdGroupIds = [...new Set(scopeRows.flatMap((row) => (row.adGroupId && !named.has(row.adGroupId) ? [row.adGroupId] : [])))];
  const adSetNames = await listAdSetNames({
    accountId: account.socialAccountId,
    platformAdAccountId: customerId,
    platformAdSetIds: unnamedAdGroupIds,
  });
  const campaignNames = new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name]));
  const nextRuns = nextRunsNow(now);
  const kinds = Object.fromEntries(
    SWEEP_KINDS.map((kind) => {
      const last = sweepsPerKind.latest[kind];
      return [
        kind,
        {
          last: last ? toFeedSweep(last) : null,
          nextAt: nextRuns[kind],
          running: last?.status === 'running',
          lastJob: reviews[kind],
        },
      ];
    }),
  ) as FeedResponse['status']['kinds'];
  const status: FeedResponse['status'] = {
    campaignsWatched: snapshot ? snapshot.payload.campaigns.filter((campaign) => campaign.status === 'ENABLED').length : null,
    checks: describeChecks({ latestFinished: sweepsPerKind.finished, config: account }),
    failedSources: describeFailedSources(sweepsPerKind.finished),
    kinds,
    jobs,
  };
  return { status, scopeRows, campaignNames, adSetNames };
}

/** `platform` narrows to one platform's accounts; absent covers every account Madison watches. */
export async function listFeed({
  workspaceId,
  platform,
  now = new Date(),
}: {
  workspaceId: string;
  platform?: MadisonPlatform;
  now?: Date;
}): Promise<FeedResponse> {
  const db = getDb();
  const accounts = madisonAccountsOf(platform);
  const reads = await Promise.all(accounts.map((account) => readAccount({ db, workspaceId, account, now })));
  const [first] = accounts;
  return {
    status: reads[0].status,
    scopes: describeScopes({
      rows: reads.flatMap((read) => read.scopeRows),
      campaignNames: new Map(reads.flatMap((read) => [...read.campaignNames])),
      adSetNames: new Map(reads.flatMap((read) => [...read.adSetNames])),
    }),
    accounts: accounts.map((account, index) => ({
      platform: account.platform,
      customerId: account.customerId,
      currency: account.currency,
      timeZone: account.timeZone,
      campaignsWatched: reads[index].status.campaignsWatched,
    })),
    timeZone: first.timeZone,
    currency: first.currency,
    customerId: first.customerId,
    generatedAt: now.toISOString(),
  };
}
