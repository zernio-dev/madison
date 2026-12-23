import { z } from 'zod';
import { CAMPAIGN_STATUS_EVENT, readEveryAutomation, STATUS_CHECK, statusAutomationNameOf } from '@madison/core/madison/rules/definitions';
import type { CampaignStatusEvent } from '@madison/core/madison/types';
import { NotSetUpError, type Source, type SourceContext } from './types';

const automationsSchema = z.object({
  automations: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
  nextCursor: z.string().nullable(),
});

const factsSchema = z.object({
  status: z.string(),
  previousStatus: z.string(),
  reasons: z.string(),
  previousReasons: z.string(),
  name: z.string().nullable().optional(),
});

const checksSchema = z.object({
  checks: z.array(
    z.object({
      checkedAt: z.string(),
      outcome: z.string(),
      event: z.string().nullable(),
      eventId: z.string().nullable(),
      subject: z.object({ id: z.string() }).nullable(),
      facts: z.unknown(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

const MAX_PAGES = 5;
const reasonsOf = (joined: string) => (joined ? joined.split(', ') : []);

type StoredChecks = z.infer<typeof checksSchema>;
type StoredCheck = StoredChecks['checks'][number];

function statusEventOf({ checkedAt, outcome, event, eventId, subject, facts: stored }: StoredCheck): CampaignStatusEvent | null {
  const facts = factsSchema.safeParse(stored);
  if (outcome !== 'triggered' || event !== CAMPAIGN_STATUS_EVENT || !eventId || !subject || !facts.success) return null;
  return {
    eventId,
    at: checkedAt,
    campaignId: subject.id,
    campaignName: facts.data.name ?? null,
    status: facts.data.status,
    previousStatus: facts.data.previousStatus,
    reasons: reasonsOf(facts.data.reasons),
    previousReasons: reasonsOf(facts.data.previousReasons),
  };
}

async function findStatusAutomationId(context: SourceContext): Promise<string> {
  const ownIds = await context.readOwnRuleIds('automations');
  const automations = await readEveryAutomation((cursor) =>
    context.client.get(
      '/api/v1/automations',
      { accountId: context.config.socialAccountId, limit: '100', ...(cursor ? { cursor } : {}) },
      automationsSchema,
    ),
  );
  const automation = automations.find(({ id }) => ownIds[id] === STATUS_CHECK);
  const name = statusAutomationNameOf(context.config);
  if (!automation) throw new NotSetUpError(`Madison's "${name}" automation is not on the account: run pnpm sync-rules --apply`);
  if (automation.status !== 'active')
    throw new NotSetUpError(`"${name}" is ${automation.status}, so it records no status change: run pnpm sync-rules --apply`);
  return automation.id;
}

/** The campaign status changes Madison's status automation recorded within the lookback, newest first. */
export const fetchStatusEvents: Source<'status-events'> = {
  key: 'status-events',
  async fetch(context): Promise<CampaignStatusEvent[]> {
    const automationId = await findStatusAutomationId(context);
    const since = context.now.getTime() - context.config.statusEventLookbackMs;
    const events: CampaignStatusEvent[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { checks, nextCursor }: StoredChecks = await context.client.get(
        `/api/v1/automations/${automationId}/checks`,
        { limit: '100', ...(cursor ? { cursor } : {}) },
        checksSchema,
      );
      const recent = checks.filter(({ checkedAt }) => Date.parse(checkedAt) >= since);
      events.push(...recent.flatMap((check) => statusEventOf(check) ?? []));
      if (recent.length < checks.length || !nextCursor) return events;
      cursor = nextCursor;
    }
    throw new Error(`More than ${MAX_PAGES} pages of status changes within the lookback: reading on would leave some out`);
  },
};
