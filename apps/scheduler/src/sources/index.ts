import type { MadisonPlatform } from '@madison/core/madison/config';
import { OUT_OF_TIME, storedSourceError } from '@madison/core/madison/stored-errors';
import type { SourceData, SourceKey, SweepKind } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';
import { fetchCampaignObjects } from './fetch-campaign-objects';
import { fetchChangeEvents } from './fetch-change-events';
import { fetchCampaignEconomics } from './fetch-campaign-economics';
import { fetchCampaignInventory } from './fetch-campaign-inventory';
import { fetchAdStrength } from './fetch-daily-gaql';
import { fetchImpressionShareWeek } from './fetch-impression-share-week';
import { fetchKeywords } from './fetch-keywords';
import { fetchNegatives } from './fetch-negatives';
import { fetchRuleChecks } from './fetch-rule-checks';
import { fetchSearchTerms } from './fetch-search-terms';
import { fetchStatusEvents } from './fetch-status-events';
import { fetchUserRules } from './fetch-user-rules';
import { fetchMetaCampaigns } from './meta/fetch-meta-campaigns';
import { fetchMetaChangeEvents } from './meta/fetch-meta-change-events';
import { fetchMetaCampaignEconomics, fetchMetaCampaignInventory } from './meta/fetch-meta-daily';
import { OutOfTimeError } from '../time-limit';
import { passingReason } from './passing-reason';
import { NotSetUpError, type Source, type SourceContext, type SourceResults } from './types';

export type { Source, SourceContext, SourceLogger, SourceResult, SourceResults } from './types';

/** What each platform's sweeps read, in order. Meta's weekly sweep reads nothing: the keyword audit is Google's alone. */
const SOURCES: Record<MadisonPlatform, Record<SweepKind, Source[]>> = {
  google: {
    hourly: [fetchCampaignObjects, fetchChangeEvents, fetchStatusEvents, fetchRuleChecks, fetchUserRules],
    daily: [fetchCampaignInventory, fetchCampaignEconomics, fetchImpressionShareWeek, fetchAdStrength, fetchRuleChecks],
    weekly: [fetchSearchTerms, fetchNegatives, fetchKeywords, fetchRuleChecks],
  },
  meta: {
    hourly: [fetchMetaCampaigns, fetchMetaChangeEvents, fetchStatusEvents, fetchRuleChecks, fetchUserRules],
    daily: [fetchMetaCampaignEconomics, fetchMetaCampaignInventory, fetchRuleChecks],
    weekly: [],
  },
};

/**
 * The account's sources run one after another, each isolated; after a 429 the rest of the sweep stays off the shared budget.
 * Another account's sweep starts with a clean slate: a Google 429 never skips Meta. Out of time, the source that reads and
 * the ones after it count as not read, and what was read before counts.
 */
export async function fetchSources(context: SourceContext): Promise<SourceResults> {
  const results: SourceResults = {};
  const soFar: Partial<SourceData> = {};
  let rateLimited = false;
  for (const source of SOURCES[context.config.platform][context.kind]) {
    if (context.stop?.aborted) {
      // With no source before it, the sweep read nothing: a failure, so that the run does not count as a good one.
      const nothingYet = Object.keys(results).length === 0;
      Object.assign(results, {
        [source.key]: nothingYet ? { status: 'failed', error: OUT_OF_TIME, rateLimited: false } : { status: 'skipped', error: OUT_OF_TIME },
      });
      continue;
    }
    if (rateLimited) {
      Object.assign(results, { [source.key]: { status: 'skipped', error: 'rate limited earlier in this sweep' } });
      continue;
    }
    try {
      const data = await source.fetch(context, soFar);
      store(results, soFar, source.key, data);
    } catch (error) {
      if (context.stop?.aborted || error instanceof OutOfTimeError) {
        context.logger.warn('The check ran out of time', { kind: context.kind, source: source.key });
        const reason = error instanceof OutOfTimeError ? error.message : OUT_OF_TIME;
        Object.assign(results, { [source.key]: { status: 'failed', error: reason, rateLimited: false } });
        continue;
      }
      const limited = error instanceof ZernioApiError && error.reason === 'rate-limited';
      rateLimited ||= limited;
      Object.assign(results, {
        [source.key]: {
          status: 'failed',
          // Madison's own words say which rule is missing. Any other error can hold Zernio's answer: that goes to the log.
          error:
            error instanceof NotSetUpError
              ? error.message
              : storedSourceError({
                  where: `the ${context.kind} check could not read ${source.key}`,
                  error,
                  log: (line) => context.logger.warn(line),
                }),
          rateLimited: limited,
          ...(error instanceof ZernioApiError && { passing: passingReason(error) }),
          ...(error instanceof NotSetUpError && { notSetUp: true }),
        },
      });
    }
  }
  return results;
}

function store<K extends SourceKey>(results: SourceResults, soFar: Partial<SourceData>, key: K, data: SourceData[K]): void {
  Object.assign(soFar, { [key]: data });
  Object.assign(results, { [key]: { status: 'ok', data, rows: Array.isArray(data) ? data.length : 1 } });
}
