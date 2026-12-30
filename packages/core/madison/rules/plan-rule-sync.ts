import { createHash } from 'node:crypto';

import type { RuleIds } from '../repositories/own-rules.repository';
import { checkOf, makesNow, type MadisonRuleDefinition } from './definitions';

/** A rule as `GET /api/v1/ads/rules` returns it. */
export interface StoredRule {
  id: string;
  name: string;
  level: string;
  filters?: unknown;
  conditions: unknown;
  lifecycle?: unknown;
  actions: unknown;
  schedule: { times?: unknown; everyMinutes?: number | null };
  cooldownMinutes: number;
  enabled: boolean;
  createdAt: string;
}

type RuleChanges = Omit<MadisonRuleDefinition['body'], 'accountId' | 'adAccountId'>;

export type RuleSyncStep =
  | { kind: 'create'; check: string; name: string; body: MadisonRuleDefinition['body'] }
  | { kind: 'rename'; ruleId: string; from: string; name: string }
  | { kind: 'update'; ruleId: string; from: string; name: string; changes: RuleChanges }
  | { kind: 'disable'; ruleId: string; name: string };

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
};

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

type Comparable = Pick<
  StoredRule,
  'level' | 'filters' | 'conditions' | 'lifecycle' | 'actions' | 'cooldownMinutes' | 'enabled' | 'schedule'
>;

export const comparable = (rule: Comparable) => ({
  level: rule.level,
  filters: rule.filters ?? [],
  conditions: rule.conditions,
  lifecycle: rule.lifecycle,
  actions: rule.actions,
  cooldownMinutes: rule.cooldownMinutes,
  enabled: rule.enabled,
  times: rule.schedule.times ?? null,
  everyMinutes: rule.schedule.everyMinutes ?? null,
});

const oldestFirst = (a: StoredRule, b: StoredRule) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Two syncs at once can each create the same rule: the enabled one wins, then the oldest, so every sync keeps the same one. */
function storedRuleOf({ check, own, ownIds }: { check: string; own: StoredRule[]; ownIds: RuleIds }): StoredRule | undefined {
  return own.filter(({ id }) => ownIds[id] === check).sort((a, b) => Number(b.enabled) - Number(a.enabled) || oldestFirst(a, b))[0];
}

/**
 * What makes the account's rules equal to the definitions: a missing rule is created (`makesNow`), a rule under another name is renamed in
 * place (name only, so its alerts stay), one whose definition differs is updated, and any other enabled rule of Madison is disabled.
 * Madison's rules are the ones in `ownIds`. Every other rule is a person's and gets no step, whatever its name.
 * A rule that already equals its definition gets no step: an update that changes what a rule judges closes its open alerts.
 */
export function planRuleSync({
  definitions,
  stored,
  ownIds,
}: {
  definitions: MadisonRuleDefinition[];
  stored: StoredRule[];
  ownIds: RuleIds;
}): RuleSyncStep[] {
  const steps: RuleSyncStep[] = [];
  const kept = new Set<string>();
  const own = stored.filter(({ id }) => Object.hasOwn(ownIds, id));
  for (const definition of definitions) {
    const { accountId: _accountId, adAccountId: _adAccountId, ...changes } = definition.body;
    const { name } = changes;
    const check = checkOf(definition);
    const existing = storedRuleOf({ check, own, ownIds });
    if (!existing) {
      if (!makesNow(definition.checkKey)) continue;
      steps.push({ kind: 'create', check, name, body: definition.body });
      continue;
    }
    kept.add(existing.id);
    if (!sameJson(comparable(existing), comparable(changes)))
      steps.push({ kind: 'update', ruleId: existing.id, from: existing.name, name, changes });
    else if (existing.name !== name) steps.push({ kind: 'rename', ruleId: existing.id, from: existing.name, name });
  }
  for (const rule of own) {
    if (!kept.has(rule.id) && rule.enabled) steps.push({ kind: 'disable', ruleId: rule.id, name: rule.name });
  }
  return steps;
}

/** One version of a rule, its name included, in a few characters. */
export const markOf = (rule: Parameters<typeof comparable>[0] & { name: string }): string =>
  createHash('sha256')
    .update(JSON.stringify(canonical({ ...comparable(rule), name: rule.name })))
    .digest('hex')
    .slice(0, 20);
