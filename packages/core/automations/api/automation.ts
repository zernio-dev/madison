/**
 * The event automation body Zernio's `/v1/automations` accepts, copied from Zernio's app for Madison's rule tests: Madison's status automation must stay one Zernio takes.
 *
 * Only the `event` kind, and only without steps: Madison's automation records each campaign status change and runs
 * nothing, and the step schemas pull in most of Zernio's automation engine. A step here is refused.
 */
import { z } from 'zod';
import { CONDITION_OPERATORS } from '../conditions/operators';
import { SYSTEM_EVENT_TYPES, systemEvent } from '../triggers/system-events';
import { durationSchema } from './duration';
import { objectIdSchema } from './object-id';
import { zodProblems, type AutomationProblem } from './problems';

const MAX_EVENT_ACCOUNTS = 100;
const AUTOMATION_STATUSES = ['active', 'paused'] as const;

/** A fact of the event (`platform`, `error`), compared like a workflow condition. */
const factLeafSchema = z
  .object({
    field: z.string().min(1),
    op: z.enum(CONDITION_OPERATORS),
    value: z.union([z.string(), z.number()]),
  })
  .strict();

type FactLeaf = z.infer<typeof factLeafSchema>;
type FactCondition = FactLeaf | { all: FactCondition[] } | { any: FactCondition[] };

/** The facts an event must have: an event automation's `filter`. */
const factConditionSchema: z.ZodType<FactCondition> = z.lazy(() =>
  z.union([
    factLeafSchema,
    z.object({ all: z.array(factConditionSchema).min(1) }).strict(),
    z.object({ any: z.array(factConditionSchema).min(1) }).strict(),
  ]),
);

/** Starts on one Zernio event in one profile, narrowed to some of its accounts and by the event's facts. */
const eventTriggerSchema = z
  .object({
    type: z.enum(SYSTEM_EVENT_TYPES),
    profileId: objectIdSchema,
    accountIds: z.array(objectIdSchema).min(1).max(MAX_EVENT_ACCOUNTS).optional(),
    filter: factConditionSchema.optional(),
  })
  .strict()
  .superRefine((trigger, ctx) => {
    if (!trigger.filter) return;
    refineFactNames({
      filter: trigger.filter,
      path: ['filter'],
      of: `"${trigger.type}"`,
      facts: systemEvent(trigger.type)?.facts ?? [],
      ctx,
    });
  });

/** Each leaf of a filter names a fact the subject has, reported at the leaf's `field`. */
function refineFactNames({
  filter,
  path,
  of,
  facts,
  ctx,
}: {
  filter: FactCondition;
  path: (string | number)[];
  of: string;
  facts: readonly { name: string }[];
  ctx: z.RefinementCtx;
}) {
  const names = new Set(facts.map(({ name }) => name));
  for (const { leaf, path: leafPath } of factLeaves(filter, path)) {
    if (names.has(leaf.field)) continue;
    ctx.addIssue({
      code: 'custom',
      path: [...leafPath, 'field'],
      message: `${of} has no fact "${leaf.field}": use one of ${[...names].join(', ')}`,
    });
  }
}

function factLeaves(condition: FactCondition, path: (string | number)[]): { leaf: FactLeaf; path: (string | number)[] }[] {
  if ('all' in condition) return condition.all.flatMap((child, index) => factLeaves(child, [...path, 'all', index]));
  if ('any' in condition) return condition.any.flatMap((child, index) => factLeaves(child, [...path, 'any', index]));
  return [{ leaf: condition, path }];
}

const eventLimitsSchema = z
  .object({
    cooldown: durationSchema.optional(),
    maxChangesPerDay: z.number().int().min(1).optional(),
  })
  .strict();

const eventDefinitionSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    status: z.enum(AUTOMATION_STATUSES).optional(),
    trigger: eventTriggerSchema,
    /** Empty: the automation only records a check of each event it matches. Zernio's step schemas are not copied. */
    steps: z.array(z.never()).max(0),
    limits: eventLimitsSchema.optional(),
  })
  .strict();

export type EventAutomationDefinition = z.output<typeof eventDefinitionSchema>;

/** Validates an input as an event automation's definition, so its problems name that kind's fields. */
export function parseAutomationDefinition({
  input,
}: {
  kind: 'event';
  input: unknown;
}): { definition: EventAutomationDefinition } | { problems: AutomationProblem[] } {
  const parsed = eventDefinitionSchema.safeParse(input);
  return parsed.success ? { definition: parsed.data } : { problems: zodProblems({ error: parsed.error }) };
}
