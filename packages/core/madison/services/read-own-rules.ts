import { z } from 'zod';
import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { findOwnRuleIds, insertOwnRuleIds, isMissingTable, type RuleIds } from '../repositories/own-rules.repository';
import { matchRulesByName } from '../rules/adopt-rules';
import { readEveryAutomation, readEveryRule } from '../rules/definitions';
import type { MadisonDb } from '../types';

const rulesSchema = z.object({
  rules: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      createdAt: z.string(),
      actions: z.array(z.object({ type: z.string() })),
    }),
  ),
});
// A kind of automation with no `steps` (a comment automation has a graph) is never Madison's: hence not an empty list.
const automationsSchema = z.object({
  automations: z.array(
    z.object({ id: z.string(), name: z.string(), trigger: z.unknown().optional(), steps: z.array(z.unknown()).default(() => ['unknown']) }),
  ),
  nextCursor: z.string().nullable(),
});

type ZernioReader = Pick<ZernioApi, 'get'>;
type Log = (message: string, context?: Record<string, unknown>) => void;

interface ReadOwnRules {
  db: MadisonDb;
  config: MadisonConfig;
  client: ZernioReader;
  logger: { info: Log; warn: Log };
}

type ReadZernio = Pick<ReadOwnRules, 'config' | 'client'>;

const readRules = ({ config: { socialAccountId: accountId, customerId: adAccountId }, client }: ReadZernio) =>
  readEveryRule(
    async ({ limit, skip }) =>
      (await client.get('/api/v1/ads/rules', { accountId, adAccountId, limit: String(limit), skip: String(skip) }, rulesSchema)).rules,
  );

const readAutomations = ({ config, client }: ReadZernio) =>
  readEveryAutomation((cursor) =>
    client.get('/api/v1/automations', { accountId: config.socialAccountId, limit: '100', ...(cursor && { cursor }) }, automationsSchema),
  );

/** Each list can have many pages: a person who waits, waits for the slower one only. */
const readBoth = (from: ReadZernio) => Promise.all([readRules(from), readAutomations(from)]);

/**
 * Madison's rules on the account by their names. It only reads; `readOwnRuleIds` stores the answer. When several rules match one
 * check, one of them can be a person's and nothing tells which: none is adopted, and the log names them.
 */
export async function findRulesToAdopt({ config, client, logger }: Omit<ReadOwnRules, 'db'>): Promise<RuleIds> {
  const ruleIds: RuleIds = {};
  const [rules, automations] = await readBoth({ config, client });
  const { matches, others } = matchRulesByName({ config, rules, automations });
  // Zernio also answers an empty list to a key that cannot see the account's profile.
  if (matches.size === 0 && others.length === 0)
    logger.warn(
      "No rule with one of Madison's names was found. If the account has Madison's rules, the Zernio API key cannot see them: fix the key, and delete the account's row in madison_own_rules if there is one, before a sync",
      { customerId: config.customerId },
    );
  for (const { id, check, does } of others)
    logger.warn(
      `Rule ${id} has Madison's name for the check "${check}", but Madison's rules only notify and this one has ${does}: it is not taken as Madison's and stays as it is`,
      { customerId: config.customerId },
    );
  for (const [check, ids] of matches) {
    if (ids.length === 1) ruleIds[ids[0]] = check;
    else
      logger.warn(
        `${ids.length} rules have Madison's name for the check "${check}", so none is taken as Madison's and all stay as they are: ${ids.join(', ')}. The check has no rule until a sync creates one`,
        { customerId: config.customerId },
      );
  }
  return ruleIds;
}

/**
 * The name of a rule or automation on the account that has one of Madison's names, or null. Also one that `findRulesToAdopt` does not take as
 * Madison's (two with one name, or one that does more than notify). It only reads. A person may have such rules, so they are
 * not "no rule". `known`: the ids Madison knows as its own, which do not count.
 */
export async function ruleWithMadisonName({ config, client, known }: ReadZernio & { known?: ReadonlySet<string> }): Promise<string | null> {
  const [rules, automations] = await readBoth({ config, client });
  const { matches, others } = matchRulesByName({ config, rules, automations });
  const id = [...[...matches.values()].flat(), ...others.map((other) => other.id)].find((one) => !known?.has(one));
  return id === undefined ? null : ([...rules, ...automations].find((rule) => rule.id === id)?.name ?? null);
}

/**
 * The ids of Madison's own rules on the account. The first call for an account adopts the rules that are there by their names and
 * stores their ids, also when it finds none. Every later call reads the ids alone, so a rule a person makes is never taken for Madison's.
 * A failed read of Zernio stores nothing, and the next call tries again.
 */
export async function readOwnRuleIds({ db, config, client, logger }: ReadOwnRules): Promise<RuleIds> {
  const { workspaceId, customerId } = config;
  const stored = await findOwnRuleIds(db, { workspaceId, customerId });
  if (stored) return stored;
  const ruleIds = await findRulesToAdopt({ config, client, logger });
  await insertOwnRuleIds(db, { workspaceId, customerId, ruleIds });
  const adopted = Object.keys(ruleIds).length;
  if (adopted > 0) logger.info("Madison's rules adopted by name, from now on known by id", { customerId, rules: adopted });
  // Another sweep or a sync may have stored the account's rules first: those are the ones that count.
  return (await findOwnRuleIds(db, { workspaceId, customerId })) ?? ruleIds;
}

/**
 * `readOwnRuleIds` for the sources of one sweep, which reads the ids once. A sweep must also work on a database whose
 * `madison_own_rules` migration has not run. Then each source finds what it needs by name, as before the table, and nothing is stored.
 * A sweep only reads the rules, so of several matches it takes the first, as before. The sync does not use this: without the table it
 * could not store what it creates.
 */
export function ownRuleIdsForSweep(read: ReadOwnRules): (of: 'rules' | 'automations') => Promise<RuleIds> {
  const { config, client, logger } = read;
  let stored: Promise<RuleIds | null> | undefined;
  const readStored = () =>
    (stored ??= readOwnRuleIds(read).catch((error: unknown) => {
      if (isMissingTable(error)) {
        logger.warn(
          "The table madison_own_rules is missing: this sweep finds Madison's rules by name. Run the database migration 0006_own-rules",
          { customerId: config.customerId },
        );
        return null;
      }
      stored = undefined; // the next source tries again
      throw error;
    }));
  return async (of) => {
    const ownIds = await readStored();
    if (ownIds) return ownIds;
    const { matches } = matchRulesByName({
      config,
      rules: of === 'rules' ? await readRules({ config, client }) : [],
      automations: of === 'automations' ? await readAutomations({ config, client }) : [],
    });
    return Object.fromEntries([...matches].map(([check, [first]]) => [first, check]));
  };
}
