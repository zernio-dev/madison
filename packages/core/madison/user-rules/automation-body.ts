import { z } from 'zod';
import type { MadisonConfig } from '../config';
import { diagramOf, withCurrency } from './rule-diagram';
import {
  ALERT_ONLY_LEVELS,
  approvedWithinADay,
  type ChangeStep,
  type RuleChange,
  ruleChangeSchema,
  isConditionGroup,
  type RuleConditionItem,
  ruleConditionSchema,
  type RuleDraft,
  type RuleMatch,
  ruleFilterSchema,
  ruleQuietHoursSchema,
  type RuleScope,
  ruleTimeSchema,
  type UserRule,
} from './contract';

/** Zernio's automation of kind `ad_rule`: how a draft is written as one, and how one is read back into a draft. */

const ALERT_STEP = 'notify.send';
const APPROVAL_STEP = 'approval.request';
/** How long a change waits for its approver. Then it is dropped. */
const APPROVAL_WAIT = '1d';

const stepSchema = z.looseObject({ type: z.string() });
type Step = z.infer<typeof stepSchema>;

/** Only what the page reads. */
export const automationSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  version: z.string(),
  lastCheckAt: z.string().nullish(),
  trigger: z.unknown(),
  subjects: z.looseObject({ each: z.string(), adAccounts: z.array(z.object({ accountId: z.string(), adAccountId: z.string() })) }),
  conditions: z.unknown(),
  alert: z.unknown().optional(),
  steps: z.array(stepSchema),
  limits: z.unknown().optional(),
});
export type Automation = z.infer<typeof automationSchema>;

/** A rule with a step Madison does not know, or with no step, is not a monitoring rule. */
const isMonitoring = ({ steps }: Pick<Automation, 'steps'>) => steps.length > 0 && steps.every(({ type }) => type === ALERT_STEP);
export const asksFirst = ({ steps }: Pick<Automation, 'steps'>) => steps.some(({ type }) => type === APPROVAL_STEP);
/** A rule that can change ads while nobody approves the change. */
export const isAutomatic = (automation: Pick<Automation, 'steps'>) => !isMonitoring(automation) && !asksFirst(automation);

/** The filters of Zernio that name objects by id. The form shows them as the choice of campaigns, ad sets and ads. */
const idFilterSchema = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('campaign_id'), op: z.literal('not_in'), values: z.array(z.string()) }),
  z.strictObject({ field: z.literal('adset_id'), op: z.literal('in'), values: z.array(z.string()) }),
  z.strictObject({ field: z.literal('ad_id'), op: z.literal('in'), values: z.array(z.string()) }),
]);

/** Text filters stay in the order they were written. One id filter of each kind at most: more would not come back as they went. */
function splitFilters(filters: ReadonlyArray<z.infer<typeof ruleFilterSchema> | z.infer<typeof idFilterSchema>>) {
  const ids = filters.filter((filter): filter is z.infer<typeof idFilterSchema> => 'values' in filter);
  const valuesOf = (field: z.infer<typeof idFilterSchema>['field']) => ids.filter((filter) => filter.field === field);
  const [excluded, adSets, ads] = (['campaign_id', 'adset_id', 'ad_id'] as const).map(valuesOf);
  if ([excluded, adSets, ads].some((found) => found.length > 1)) return null;
  return {
    text: filters.filter((filter): filter is z.infer<typeof ruleFilterSchema> => !('values' in filter)),
    excludedCampaignIds: excluded[0]?.values ?? [],
    adSetIds: adSets[0]?.values ?? [],
    adIds: ads[0]?.values ?? [],
  };
}

/** Zernio's `{ all: [...] }` or `{ any: [...] }`, groups inside, as the form's list: in the same order, so a save sends it back the same. */
type ZernioGroup = { all: unknown[] } | { any: unknown[] };
const zernioGroupSchema = z.union([
  z.strictObject({ all: z.array(z.unknown()).min(1) }),
  z.strictObject({ any: z.array(z.unknown()).min(1) }),
]);

function conditionsOf(value: unknown): { match: RuleMatch; conditions: RuleConditionItem[] } | null {
  const group = zernioGroupSchema.safeParse(value);
  if (!group.success) return null;
  const match: RuleMatch = 'all' in group.data ? 'all' : 'any';
  const items = 'all' in group.data ? group.data.all : group.data.any;
  const conditions: RuleConditionItem[] = [];
  for (const item of items) {
    const leaf = ruleConditionSchema.safeParse(item);
    const inner = leaf.success ? null : conditionsOf(item);
    if (!leaf.success && !inner) return null;
    conditions.push(leaf.success ? leaf.data : (inner as NonNullable<typeof inner>));
  }
  return { match, conditions };
}

/** The form's list as Zernio writes it. */
const zernioConditions = ({ match, conditions }: { match: RuleMatch; conditions: readonly RuleConditionItem[] }): ZernioGroup =>
  ({ [match]: conditions.map((item) => (isConditionGroup(item) ? zernioConditions(item) : item)) }) as ZernioGroup;

// Strict on purpose: more than one set time, a start or an end, and a filter that is not a text filter or an id filter are not in
// the form. A condition with a field the form does not know (a result's attribution model) is not either. Hold and critical
// conditions are not either, but they stay as they are when a person saves (`withAlert`), so a rule of Madison's can be edited.
const formShape = z.object({
  trigger: z.union([
    z
      .strictObject({ type: z.literal('schedule'), every: z.string(), quietHours: ruleQuietHoursSchema.optional() })
      .transform(({ every, quietHours }) => ({ every, times: [], quietHours: quietHours ?? null })),
    z
      .strictObject({ type: z.literal('schedule'), times: z.array(ruleTimeSchema).length(1), quietHours: ruleQuietHoursSchema.optional() })
      .transform(({ times, quietHours }) => ({ every: null, times, quietHours: quietHours ?? null })),
  ]),
  subjects: z.strictObject({
    each: z.string(),
    adAccounts: z.array(z.object({ adAccountId: z.string() })).length(1),
    campaignIds: z.array(z.string()).optional(),
    filters: z.array(z.union([ruleFilterSchema, idFilterSchema])).optional(),
  }),
  conditions: z.unknown().transform((value, context) => {
    const found = conditionsOf(value);
    if (!found) context.addIssue({ code: 'custom', message: 'The form cannot hold these conditions' });
    return found ?? z.NEVER;
  }),
  alert: z.looseObject({ confirmChecks: z.number().optional() }),
});
const changeLimits = z.strictObject({ cooldown: z.string(), maxChangesPerDay: z.number(), maxChangesPerObject: z.number().optional() });

/** Zernio writes a change by a percentage as `by: "+20%"` with `max`, or `by: "-20%"` with `min`. */
function formStepOf({ id: _id, by, max, min, ...step }: Step): unknown {
  const [, sign, percent] = /^([+-])(\d+)%$/.exec(String(by)) ?? [];
  if (!sign) return step;
  const up = sign === '+';
  return { ...step, direction: up ? 'increase' : 'decrease', percent: Number(percent), limit: up ? max : min };
}

function zernioStepOf(step: ChangeStep): Step {
  if (!('direction' in step)) return step;
  const { direction, percent, limit, ...rest } = step;
  return direction === 'increase' ? { ...rest, by: `+${percent}%`, max: limit } : { ...rest, by: `-${percent}%`, min: limit };
}

/** The one change of the rule with both limits, or null when the form cannot show it whole. */
function changeOf({ steps, limits }: Automation): RuleChange | null {
  const acting = steps.filter(({ type }) => type !== ALERT_STEP && type !== APPROVAL_STEP);
  const parsedLimits = changeLimits.safeParse(limits);
  const approval = steps.find(({ type }) => type === APPROVAL_STEP);
  if (acting.length !== 1 || !parsedLimits.success || (approval && !approvedWithinADay(String(approval.expiresIn)))) return null;
  const parsed = ruleChangeSchema.safeParse({
    step: formStepOf(acting[0]),
    approval: asksFirst({ steps }) ? 'ask' : 'automatic',
    ...parsedLimits.data,
  });
  return parsed.success ? parsed.data : null;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The part of a rule that the form cannot hold, in words for the person: `Madison cannot edit a rule with ... yet`. */
function gapOf(automation: Automation, part: PropertyKey | undefined): string {
  const trigger = isObject(automation.trigger) ? automation.trigger : {};
  const subjects = automation.subjects as Record<string, unknown>;
  if (part === 'trigger')
    return 'startsAt' in trigger || 'endsAt' in trigger
      ? 'start and end dates'
      : Array.isArray(trigger.times) && trigger.times.length > 1
        ? 'more than one set time'
        : 'a schedule of another kind';
  if (part === 'subjects')
    return 'groups' in subjects
      ? 'campaign groups'
      : automation.subjects.adAccounts.length !== 1
        ? 'more than one ad account'
        : 'filters such as days live or days since a change';
  if (part === 'conditions') return 'a condition such as a result metric';
  if (part === 'alert') return 'an alert of another kind';
  const acting = automation.steps.filter(({ type }) => type !== ALERT_STEP && type !== APPROVAL_STEP);
  if (acting.length > 0 && ALERT_ONLY_LEVELS.has(automation.subjects.each)) return 'a change of keywords or search terms';
  if (acting.length > 1) return 'more than one change';
  const approval = automation.steps.find(({ type }) => type === APPROVAL_STEP);
  if (approval && !approvedWithinADay(String(approval.expiresIn))) return 'an approval that waits more than a day';
  const limits = changeLimits.safeParse(automation.limits);
  const formLimits = ruleChangeSchema.pick({ cooldown: true, maxChangesPerDay: true, maxChangesPerObject: true });
  if (acting.length === 1 && !(limits.success && formLimits.safeParse(limits.data).success)) return 'change limits of another kind';
  return acting.length === 0 ? 'no step that this page knows' : 'a change of another kind, such as a copy or a name tag';
}

type DraftOrGap = { draft: RuleDraft; gap: null } | { draft: null; gap: string };
const gap = (text: string): DraftOrGap => ({ draft: null, gap: text });

function draftOf(automation: Automation, customerId: string): DraftOrGap {
  const parsed = formShape.safeParse(automation);
  const change = isMonitoring(automation) || ALERT_ONLY_LEVELS.has(automation.subjects.each) ? null : changeOf(automation);
  if (!parsed.success) return gap(gapOf(automation, parsed.error.issues[0]?.path[0]));
  if (!change && !isMonitoring(automation)) return gap(gapOf(automation, 'steps'));
  const { trigger, subjects, conditions, alert } = parsed.data;
  const filters = splitFilters(subjects.filters ?? []);
  if (!filters) return gap(gapOf(automation, 'subjects'));
  return {
    gap: null,
    draft: {
      customerId,
      name: automation.name,
      level: subjects.each,
      ...trigger,
      scope: {
        campaignIds: subjects.campaignIds ?? [],
        excludedCampaignIds: filters.excludedCampaignIds,
        adSetIds: filters.adSetIds,
        adIds: filters.adIds,
      },
      filters: filters.text,
      ...conditions,
      confirmChecks: alert.confirmChecks ?? 1,
      change,
    },
  };
}

const zernioOrigin = (env: Record<string, string | undefined>) => (env.ZERNIO_URL || 'https://zernio.com').replace(/\/$/, '');

/** Where the rule is edited in Zernio's own app: the page that Zernio's list of automations opens for a row. */
export const ruleEditUrl = (id: string, env: Record<string, string | undefined> = process.env) =>
  `${zernioOrigin(env)}/dashboard/automations/${encodeURIComponent(id)}`;

/** Where a new ad rule is made in Zernio's own app: its rule builder, with the kind already picked. */
export const ruleBuilderUrl = (env: Record<string, string | undefined> = process.env) =>
  `${zernioOrigin(env)}/dashboard/automations/new?kind=ad_rule`;

export const approversOf = ({ steps }: Automation) =>
  z
    .array(z.string())
    .catch([])
    .parse(steps.find(({ type }) => type === APPROVAL_STEP)?.to);

export function toUserRule({
  automation,
  account,
}: {
  automation: Automation;
  account: Pick<MadisonConfig, 'customerId' | 'platform'> & Partial<Pick<MadisonConfig, 'currency'>>;
}): UserRule {
  const monitoring = isMonitoring(automation);
  const { draft, gap: notInForm } = draftOf(automation, account.customerId);
  return {
    id: automation.id,
    version: automation.version,
    customerId: account.customerId,
    platform: account.platform,
    name: automation.name,
    active: automation.status === 'active',
    level: automation.subjects.each,
    monitoring,
    approval: monitoring ? null : isAutomatic(automation) ? 'automatic' : 'ask',
    approvers: approversOf(automation),
    draft,
    ...(notInForm === null ? {} : { notInForm }),
    diagram: withCurrency(diagramOf(automation), account.currency),
    editUrl: ruleEditUrl(automation.id),
    lastCheckAt: automation.lastCheckAt ?? null,
  };
}

type Account = Pick<MadisonConfig, 'customerId' | 'socialAccountId'>;

/** The steps of a rule that changes ads. A saved rule keeps its own approval and alert steps: who approves and who is told stay as they are. */
export function changeSteps({
  change,
  approver,
  current,
}: {
  change: RuleChange;
  approver: string | null;
  current: readonly Step[] | null;
}): Step[] {
  const approval = current?.find(({ type }) => type === APPROVAL_STEP) ?? { type: APPROVAL_STEP, to: [approver], expiresIn: APPROVAL_WAIT };
  return [
    ...(change.approval === 'ask' ? [approval] : []),
    zernioStepOf(change.step),
    ...(current ? current.filter(({ type }) => type === ALERT_STEP) : [{ type: ALERT_STEP }]),
  ];
}

const limitsOf = ({ cooldown, maxChangesPerDay, maxChangesPerObject }: RuleChange) => ({
  cooldown,
  maxChangesPerDay,
  ...(maxChangesPerObject === undefined ? {} : { maxChangesPerObject }),
});

const idFilters = ({ excludedCampaignIds, adSetIds, adIds }: RuleScope) => [
  ...(excludedCampaignIds.length ? [{ field: 'campaign_id', op: 'not_in', values: excludedCampaignIds }] : []),
  ...(adSetIds.length ? [{ field: 'adset_id', op: 'in', values: adSetIds }] : []),
  ...(adIds.length ? [{ field: 'ad_id', op: 'in', values: adIds }] : []),
];

/** The alert of the form, and what the form does not show of the saved alert (a hold or a critical condition) as it was. */
const withAlert = ({ confirmChecks, current }: { confirmChecks: number; current: unknown }) => ({
  ...(isObject(current) ? current : {}),
  confirmChecks,
});

/**
 * The fields the form owns. `alert` is always there: Zernio opens an alert only for a rule that has it. A monitoring rule has no
 * `steps` here, so that an edit leaves its alert as it is. `currentAlert` is the alert the rule has now, absent for a new rule.
 */
export function fieldsOf({
  draft,
  account,
  steps,
  currentAlert = null,
}: {
  draft: RuleDraft;
  account: Account;
  steps: readonly Step[] | null;
  currentAlert?: unknown;
}) {
  const filters = [...draft.filters, ...idFilters(draft.scope)];
  const quietHours = draft.quietHours ? { quietHours: draft.quietHours } : {};
  return {
    name: draft.name,
    trigger:
      draft.every === null
        ? { type: 'schedule', times: draft.times, ...quietHours }
        : { type: 'schedule', every: draft.every, ...quietHours },
    subjects: {
      each: draft.level,
      adAccounts: [{ accountId: account.socialAccountId, adAccountId: account.customerId }],
      ...(draft.scope.campaignIds.length ? { campaignIds: draft.scope.campaignIds } : {}),
      ...(filters.length ? { filters } : {}),
    },
    conditions: zernioConditions(draft),
    alert: withAlert({ confirmChecks: draft.confirmChecks, current: currentAlert }),
    // Saved paused, always: a person turns it on after they saw what it would change.
    ...(draft.change && steps ? { steps, limits: limitsOf(draft.change), status: 'paused' } : {}),
  };
}

/** A new rule. The steps come from the form's own kinds of change, so no request can give the rule another one. */
export function newRuleBody({
  draft,
  account,
  active,
  approver,
}: {
  draft: RuleDraft;
  account: Account;
  active: boolean;
  approver: string | null;
}) {
  const { change } = draft;
  if (change) return fieldsOf({ draft, account, steps: changeSteps({ change, approver, current: null }) });
  return { ...fieldsOf({ draft, account, steps: null }), steps: [{ type: ALERT_STEP }], status: active ? 'active' : 'paused' };
}
