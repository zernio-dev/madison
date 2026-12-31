import { z } from 'zod';
import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { findOwnRuleIds, isMissingTable, type RuleIds } from '../repositories/own-rules.repository';
import {
  checkOf,
  madisonRules,
  makesNow,
  type MadisonRuleDefinition,
  readEveryAutomation,
  readEveryRule,
  readsHourlyWindow,
  STATUS_CHECK,
  statusAutomationOf,
} from '../rules/definitions';
import { watchesOtherAdAccount } from '../rules/adopt-rules';
import { planRuleSync, sameJson, type RuleSyncStep, type StoredRule } from '../rules/plan-rule-sync';
import type { MadisonDb } from '../types';
import { refuseDeleted } from '../workspace-exit/refuse-deleted';
import { createOwnRule, hasNoPlace, newRule, newStatusAutomation } from './create-own-rule';
import type { IsElsewhere } from './lost-alerts';
import { readHourlyWindows } from './read-hourly-windows';
import { findRulesToAdopt, readOwnRuleIds } from './read-own-rules';

export const storedRuleSchema: z.ZodType<StoredRule> = z.object({
  id: z.string(),
  name: z.string(),
  level: z.string(),
  filters: z.unknown().optional(),
  conditions: z.unknown(),
  lifecycle: z.unknown().optional(),
  actions: z.unknown(),
  schedule: z.object({ times: z.unknown().optional(), everyMinutes: z.number().nullable().optional() }),
  cooldownMinutes: z.number(),
  enabled: z.boolean(),
  createdAt: z.string(),
});
const rulesSchema = z.object({ rules: z.array(storedRuleSchema) });
const automationsSchema = z.object({
  automations: z.array(
    z.object({ id: z.string(), name: z.string(), status: z.string(), trigger: z.unknown().optional(), steps: z.unknown().optional() }),
  ),
  nextCursor: z.string().nullable(),
});

interface SyncContext {
  config: MadisonConfig;
  db: MadisonDb;
  /** Its key must belong to the ad accounts' owner team and be allowed to write. */
  api: ZernioApi;
  dryRun: boolean;
  log: (line: string) => void;
  /**
   * Asked before a rule of Madison's that a person may have changed is written over (a rule whose body differs, a rule that is
   * turned off). Absent: no question, as before. A rule that is not confirmed stays as it is, and the rest of the sync goes on.
   */
  confirmRewrite?: (lines: string[]) => Promise<boolean>;
  /** Makes only what Madison never made here: a rule or a status automation that a person deleted stays deleted, and a paused one paused. */
  onlyNew?: boolean;
  isElsewhere?: IsElsewhere;
  clock?: () => Date;
  /** Asked just before each write at Zernio. It throws when another run has the ad account now. */
  mayGoOn?: () => Promise<void>;
}

/** The two looks before each write. */
async function mayWrite({ db, config, mayGoOn }: SyncContext): Promise<void> {
  await refuseDeleted(db, config.workspaceId);
  await mayGoOn?.();
}

function describe(step: RuleSyncStep): string {
  if (step.kind === 'create') return `create ${step.name}`;
  if (step.kind === 'rename') return `rename ${step.from} to ${step.name} (${step.ruleId})`;
  if (step.kind === 'update' && step.from !== step.name) return `update ${step.from} and rename it to ${step.name} (${step.ruleId})`;
  return `${step.kind} ${step.name} (${step.ruleId})`;
}

type Applying = { context: SyncContext; ownIds: RuleIds };

async function apply({ context, ownIds, step }: Applying & { step: RuleSyncStep }): Promise<void> {
  const { api } = context;
  await mayWrite(context);
  if (step.kind === 'create') {
    await createOwnRule({ ...context, rule: newRule(step), known: ownIds });
    return;
  }
  const body = step.kind === 'rename' ? { name: step.name } : step.kind === 'update' ? step.changes : { enabled: false };
  await api.request({ method: 'PATCH', path: `/api/v1/ads/rules/${step.ruleId}`, body, schema: z.unknown() });
}

type ReadZernio = { config: MadisonConfig; api: Pick<ZernioApi, 'get'> };

/** Every ad rule on the account, a person's too. */
export const readStoredRules = ({ config, api }: ReadZernio): Promise<StoredRule[]> =>
  readEveryRule(
    async ({ limit, skip }) =>
      (
        await api.get(
          '/api/v1/ads/rules',
          { accountId: config.socialAccountId, adAccountId: config.customerId, limit: String(limit), skip: String(skip) },
          rulesSchema,
        )
      ).rules,
  );

/** The automations of the connection, without those that watch another of its ad accounts. */
const readStoredAutomations = async ({ config, api }: ReadZernio) =>
  (
    await readEveryAutomation((cursor) =>
      api.get('/api/v1/automations', { accountId: config.socialAccountId, limit: '100', ...(cursor && { cursor }) }, automationsSchema),
    )
  ).filter(({ trigger }) => !watchesOtherAdAccount({ trigger, config }));

const planSteps = async ({ context: { config, api }, ownIds }: { context: SyncContext; ownIds: RuleIds }): Promise<RuleSyncStep[]> =>
  planRuleSync({ definitions: madisonRules(config), stored: await readStoredRules({ config, api }), ownIds });

const writesHourlyWindow = (step: RuleSyncStep) =>
  (step.kind === 'create' && readsHourlyWindow(step.body)) || (step.kind === 'update' && readsHourlyWindow(step.changes));

/**
 * The steps Zernio will take. It refuses a rule with an hourly window on an ad account whose hourly numbers it does not keep, and
 * one refusal would stop the sync before the rules after it. A rule that is left out stays as it is.
 */
export async function splitRefused({
  config,
  api,
  steps,
}: {
  config: MadisonConfig;
  api: Pick<ZernioApi, 'get'>;
  steps: RuleSyncStep[];
}): Promise<{ kept: RuleSyncStep[]; refused: RuleSyncStep[] }> {
  const hourly = steps.filter(writesHourlyWindow);
  if (hourly.length === 0 || (await readHourlyWindows({ config, client: api }))) return { kept: steps, refused: [] };
  return { kept: steps.filter((step) => !hourly.includes(step)), refused: hourly };
}

const leftOut = (step: RuleSyncStep) =>
  `left out, not possible here: ${describe(step)}. Zernio does not keep hourly numbers for this ad account`;

/** `splitRefused`, and the log names each rule that is left out. */
async function withoutRefused({ context, steps }: { context: SyncContext; steps: RuleSyncStep[] }): Promise<RuleSyncStep[]> {
  const { config, api, log } = context;
  const { kept, refused } = await splitRefused({ config, api, steps });
  for (const step of refused) log(`${config.customerId}: ${leftOut(step)}`);
  return kept;
}

async function run({ context, ownIds, steps }: Applying & { steps: RuleSyncStep[] }): Promise<void> {
  const { config, api, dryRun, log } = context;
  let noPlace = false;
  for (const step of steps) {
    if (noPlace && writesHourlyWindow(step)) {
      log(`${config.customerId}: ${leftOut(step)}`);
      continue;
    }
    log(`${config.customerId}: ${dryRun ? 'would ' : ''}${describe(step)}`);
    if (dryRun) continue;
    try {
      await apply({ context, ownIds, step });
    } catch (error) {
      // Zernio's last place went to another ad account since the steps were planned: the other rules are made all the same.
      if (!writesHourlyWindow(step) || !(await hasNoPlace({ error, config, client: api }))) throw error;
      noPlace = true;
      log(`${config.customerId}: ${leftOut(step)}`);
    }
  }
}

type StatusChange = 're-enable' | 'rename' | 'update';

/** What the sync does with the event automation that the status-flip check reads: nothing, make it, or change the one that is there. */
async function statusStepOf({ config, api, ownIds }: { config: MadisonConfig; api: Pick<ZernioApi, 'get'>; ownIds: RuleIds }) {
  const wanted = statusAutomationOf(config);
  const existing = (await readStoredAutomations({ config, api })).find(({ id }) => ownIds[id] === STATUS_CHECK);
  const { name, status, trigger, steps } = wanted;
  const change: 'create' | StatusChange | null = !existing
    ? 'create'
    : sameJson(
          { name: existing.name, status: existing.status, trigger: existing.trigger, steps: existing.steps },
          { name, status, trigger, steps },
        )
      ? null
      : existing.status !== status
        ? 're-enable'
        : existing.name !== name
          ? 'rename'
          : 'update';
  return { name, wanted, existing, change };
}

/** The event automation the status-flip check reads, kept equal to `statusAutomationOf`: a paused one is turned back on. */
async function syncStatusAutomation({ context, ownIds }: { context: SyncContext; ownIds: RuleIds }): Promise<void> {
  const { config, api, dryRun, log } = context;
  if (context.onlyNew && Object.values(ownIds).includes(STATUS_CHECK)) return;
  const { name, wanted, existing, change } = await statusStepOf({ config, api, ownIds });
  if (!change) return;
  if (!existing) {
    log(`${config.customerId}: ${dryRun ? 'would ' : ''}create ${name}`);
    if (dryRun) return;
    await mayWrite(context);
    await createOwnRule({ ...context, rule: newStatusAutomation(config), known: ownIds });
    return;
  }
  const said =
    change === 're-enable' ? `re-enable (was ${existing.status})` : change === 'rename' ? `rename ${existing.name} to` : 'update';
  // No question here: the status automation is not a rule on the Rules page, and Madison made it at the connect of the account.
  log(`${config.customerId}: ${dryRun ? 'would ' : ''}${said} ${name} (${existing.id})`);
  if (dryRun) return;
  await mayWrite(context);
  await api.request({ method: 'PATCH', path: `/api/v1/automations/${existing.id}`, body: wanted, schema: z.unknown() });
}

/** What a sync would change on one ad account, read only. The same plan `syncAccountRules` follows, given the same ids. */
export interface AccountRulePlan {
  /** The steps that would run, with no rule that Zernio refuses on this ad account. */
  steps: RuleSyncStep[];
  /** What the sync does with the status automation; null when it is as it should be. */
  status: { name: string; change: 'create' | StatusChange } | null;
  /** How many rules and automations Madison wants here, without the ones this ad account cannot have. */
  wanted: number;
  /** The rules that Madison wants here, without the ones this ad account cannot have. */
  definitions: MadisonRuleDefinition[];
  /** Every ad rule on the account that the plan was made from. */
  stored: StoredRule[];
}

export async function planAccountRules({
  config,
  api,
  ownIds,
}: {
  config: MadisonConfig;
  api: Pick<ZernioApi, 'get'>;
  ownIds: RuleIds;
}): Promise<AccountRulePlan> {
  const stored = await readStoredRules({ config, api });
  const there = new Set(stored.flatMap(({ id }) => (Object.hasOwn(ownIds, id) ? [ownIds[id]] : [])));
  const definitions = madisonRules(config).filter((rule) => makesNow(rule.checkKey) || there.has(checkOf(rule)));
  const { kept, refused } = await splitRefused({ config, api, steps: planRuleSync({ definitions, stored, ownIds }) });
  const { name, change } = await statusStepOf({ config, api, ownIds });
  // A refused rule is a create or an update of a rule that is wanted, and this ad account cannot have it: it is not counted.
  const left = refused.filter(({ kind }) => kind !== 'disable');
  const refusedNames = new Set(left.map((step) => step.name));
  return {
    steps: kept,
    status: change && { name, change },
    wanted: definitions.length - left.length + 1,
    definitions: definitions.filter(({ body }) => !refusedNames.has(body.name)),
    stored,
  };
}

/**
 * A dry run stores nothing, so on an account that was never adopted it only looks up what the adoption would find. It also runs before
 * the migration that makes the table, to show what the adoption will do.
 */
async function ownIdsOf({ config, db, api, dryRun, log }: SyncContext): Promise<RuleIds> {
  const line = (message: string) => log(`${config.customerId}: ${message}`);
  const logger = { info: line, warn: line };
  if (!dryRun) {
    return readOwnRuleIds({ db, config, client: api, logger }).catch((error: unknown) => {
      if (!isMissingTable(error)) throw error;
      throw new Error('The table madison_own_rules is missing: run the database migration 0006_own-rules first. Nothing was written', {
        cause: error,
      });
    });
  }
  const stored = await findOwnRuleIds(db, { workspaceId: config.workspaceId, customerId: config.customerId }).catch((error: unknown) => {
    if (!isMissingTable(error)) throw error;
    line('The table madison_own_rules is missing: run the database migration 0006_own-rules before a real sync');
    return null;
  });
  if (stored) return stored;
  const adoptable = await findRulesToAdopt({ config, client: api, logger });
  for (const [ruleId, check] of Object.entries(adoptable)) line(`would take ${ruleId} as Madison's rule for "${check}"`);
  return adoptable;
}

const rewrites = (step: RuleSyncStep) => step.kind === 'update' || step.kind === 'disable' || step.kind === 'rename';

/** Without a question (`confirmRewrite` absent, or a dry run), every step. With one: the rewrites that the person did not confirm are left out. */
async function confirmed({ context, steps }: { context: SyncContext; steps: RuleSyncStep[] }): Promise<RuleSyncStep[]> {
  const { confirmRewrite, dryRun, config, log } = context;
  const rewriting = steps.filter(rewrites);
  if (!confirmRewrite || dryRun || rewriting.length === 0) return steps;
  if (await confirmRewrite(rewriting.map((step) => `${config.customerId}: ${describe(step)}`))) return steps;
  for (const step of rewriting) log(`${config.customerId}: left as it is, not confirmed: ${describe(step)}`);
  return steps.filter((step) => !rewrites(step));
}

/**
 * Keeps Madison's rules on one ad account equal to rules/definitions.ts, through Zernio's public API: creates the missing ones,
 * renames or updates the ones that differ, and disables the ones no definition has any more. It also keeps the status automation.
 * It touches only the rules whose ids Madison stored. A rule a person made is never changed, whatever its name.
 * On an ad account without hourly numbers it leaves out the rules that need them, and does the rest.
 */
export async function syncAccountRules(context: SyncContext): Promise<void> {
  const ownIds = await ownIdsOf(context);
  const made = new Set(context.onlyNew ? Object.values(ownIds) : []);
  const wanted = (await planSteps({ context, ownIds })).filter((step) => step.kind !== 'create' || !made.has(step.check));
  const planned = await withoutRefused({ context, steps: wanted });
  const steps = await confirmed({ context, steps: planned });
  await run({ context, ownIds, steps });
  if (!context.dryRun && steps.some(({ kind }) => kind === 'create')) {
    // The API takes the same rule twice, so a sync that ran at the same time may have created it too: both disable the newer copy.
    const { workspaceId, customerId } = context.config;
    const after = await findOwnRuleIds(context.db, { workspaceId, customerId });
    // A disable that the person did not confirm stays undone.
    const declined = new Set(planned.filter((step) => rewrites(step) && !steps.includes(step)).map(describe));
    const copies = (await planSteps({ context, ownIds: after ?? ownIds })).filter(
      (step) => step.kind === 'disable' && !declined.has(describe(step)),
    );
    await run({ context, ownIds, steps: copies });
  }
  await syncStatusAutomation({ context, ownIds });
}
