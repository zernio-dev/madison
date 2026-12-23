import { z } from 'zod';
import type { MadisonConfig } from '../config';
import { checkOfRuleName, STATUS_CHECK } from './definitions';

/** What the match by name reads of a rule in `GET /api/v1/ads/rules`. Zernio does not say who or which key made a rule. */
export interface NamedRule {
  id: string;
  name: string;
  enabled: boolean;
  createdAt: string;
  actions: ReadonlyArray<{ type: string }>;
}

export interface RulesByName {
  /** The ids of the rules that can be Madison's, per check. */
  matches: Map<string, string[]>;
  /** The rules that have a Madison name but do something Madison's rules never do: a person's. */
  others: Array<{ id: string; check: string; does: string }>;
}

const adAccountTriggerSchema = z.object({ filter: z.object({ field: z.literal('adAccountId'), value: z.string() }) });

/**
 * Whether an automation watches another ad account than this one. Zernio lists the automations of a connection, which can have
 * several ad accounts, and Madison gives the status automation of each the same name.
 */
export function watchesOtherAdAccount({ trigger, config }: { trigger: unknown; config: MadisonConfig }): boolean {
  const parsed = adAccountTriggerSchema.safeParse(trigger);
  return parsed.success && parsed.data.filter.value !== config.customerId;
}

const oldestFirst = (a: NamedRule, b: NamedRule) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * The rules with exactly a name Madison gave. All of Madison's rules only notify, so a rule that does anything else is a person's.
 * Enabled rules come first, then the oldest.
 */
export function matchRulesByName({
  config,
  rules,
  automations,
}: {
  config: MadisonConfig;
  rules: readonly NamedRule[];
  automations: ReadonlyArray<{ id: string; name: string; trigger?: unknown; steps: readonly unknown[] }>;
}): RulesByName {
  const matches = new Map<string, string[]>();
  const others: RulesByName['others'] = [];
  const add = ({ id, check }: { id: string; check: string }) => matches.set(check, [...(matches.get(check) ?? []), id]);
  for (const rule of [...rules].sort((a, b) => Number(b.enabled) - Number(a.enabled) || oldestFirst(a, b))) {
    const check = checkOfRuleName({ name: rule.name, config });
    if (!check || check === STATUS_CHECK) continue;
    const does = rule.actions.flatMap(({ type }) => (type === 'notify' ? [] : [type]));
    if (does.length === 0) add({ id: rule.id, check });
    else others.push({ id: rule.id, check, does: does.join(', ') });
  }
  // The status automation has no steps: it only records each change.
  for (const { id, name, trigger, steps } of automations) {
    if (checkOfRuleName({ name, config }) !== STATUS_CHECK || watchesOtherAdAccount({ trigger, config })) continue;
    if (steps.length === 0) add({ id, check: STATUS_CHECK });
    else others.push({ id, check: STATUS_CHECK, does: 'steps of its own' });
  }
  return { matches, others };
}
