import { z } from 'zod';
import { conditionLeaves, type RuleConditionItem, type RuleReview } from './contract';
import type { ZernioRulesApi } from './zernio-rules-api';

/** Reads what a rule would do, with Zernio's preview and replay of an unsaved rule. Both act on nothing. */

const REPLAYED_DAYS = '30';
const SHOWN = 10;
/** Zernio reads the metrics of the whole ad account for these, which takes longer than its other answers. */
const TIMEOUT_MS = 100_000;
const ALERT_STEP = 'notify.send';
/** The replay knows that nothing would change. With any other reason it does not know, and the rule itself may act. */
const NO_CHANGE = new Set(['at_limit', 'already_at_amount']);

/** The replay reads whole days. Zernio has a note for the metrics it never matches, and none for hourly windows: so any window but these counts as one. */
const REPLAYED_WINDOW = /^(today|yesterday|last_\d+d|this_month|last_month|\d+_to_\d+_days_ago)$/;
const BLIND_NOTES = new Set(['results_not_replayed', 'google_metrics_not_replayed']);

const subject = z.object({ id: z.string(), name: z.string().nullish() });
const previewSchema = z.object({
  evaluated: z.number(),
  matched: z.number(),
  subjects: z.array(z.object({ subject, matched: z.boolean() })),
});
const replaySchema = z.object({
  from: z.string(),
  to: z.string(),
  currency: z.string().nullish(),
  days: z.array(
    z.object({
      date: z.string(),
      actions: z.array(
        z.object({
          subject,
          type: z.string(),
          budget: z.object({ from: z.number(), to: z.number() }).nullish(),
          skipped: z.string().nullish(),
        }),
      ),
    }),
  ),
  notes: z.array(z.object({ code: z.string().optional(), message: z.string() })),
});

const nameOf = ({ id, name }: z.infer<typeof subject>) => name ?? id;

export async function reviewChange({
  api,
  definition,
  conditions,
}: {
  api: ZernioRulesApi;
  definition: unknown;
  conditions: readonly RuleConditionItem[];
}): Promise<Pick<RuleReview, 'now' | 'past'>> {
  const ask = { method: 'POST', body: definition, changesNothing: true, timeoutMs: TIMEOUT_MS } as const;
  const [preview, replay] = await Promise.all([
    api({ ...ask, path: '/automations/previews', schema: previewSchema }),
    api({ ...ask, path: '/automations/backtests', query: { days: REPLAYED_DAYS }, schema: replaySchema }),
  ]);
  const acting = replay.days.map(({ date, actions }) => ({ date, actions: actions.filter(({ type }) => type !== ALERT_STEP) }));
  const unknown = acting.flatMap(({ actions }) => actions).filter(({ skipped }) => skipped && !NO_CHANGE.has(skipped)).length;
  const changes = acting.flatMap(({ date, actions }) =>
    actions
      .filter(({ skipped }) => !skipped)
      .map(({ subject: on, type, budget }) => ({ date, name: nameOf(on), type, from: budget?.from ?? null, to: budget?.to ?? null })),
  );
  return {
    now: {
      evaluated: preview.evaluated,
      matched: preview.matched,
      names: preview.subjects
        .filter(({ matched }) => matched)
        .slice(0, SHOWN)
        .map(({ subject: on }) => nameOf(on)),
    },
    past: {
      blind:
        conditionLeaves(conditions).some(({ window }) => !REPLAYED_WINDOW.test(window)) ||
        replay.notes.some(({ code }) => code !== undefined && BLIND_NOTES.has(code)),
      from: replay.from,
      to: replay.to,
      currency: replay.currency ?? null,
      total: changes.length,
      unknown,
      changes: changes.slice(-SHOWN).reverse(),
      notes: replay.notes.map(({ message }) => message),
    },
  };
}
