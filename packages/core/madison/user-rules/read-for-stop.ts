import { z } from 'zod';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { type Automation, asksFirst, automationSchema, isAutomatic } from './automation-body';
import type { ZernioRulesApi } from './zernio-rules-api';

/** The read of all rules of Zernio. "Stop all automatic rules" takes only what a stop needs, so that a rule with another odd field still stops. */

/** `null` where Zernio's answer does not have the field, or has it in another form. */
const known = <T>(schema: z.ZodType<T>) => schema.nullable().catch(null);
const NOTHING_KNOWN = { id: null, name: null, status: null, steps: null, subjects: null };
const ruleSchema = z
  .object({
    id: known(z.string().min(1)),
    name: known(z.string().min(1)),
    status: known(z.string()),
    steps: known(z.array(known(z.looseObject({ type: z.string() })))),
    subjects: known(z.object({ adAccounts: known(z.array(known(z.object({ accountId: z.string(), adAccountId: z.string() })))) })),
  })
  .catch(NOTHING_KNOWN);
type LooseRule = z.infer<typeof ruleSchema>;

const pageSchema = z.object({
  data: z.array(z.unknown()),
  pagination: known(z.object({ nextCursor: z.string().nullish() })),
});

/** A rule as far as a stop knows it. `automatic` and `accounts` are null when Zernio's answer does not say it. */
export interface RuleForStop {
  id: string | null;
  name: string | null;
  on: boolean;
  automatic: boolean | null;
  /** Whether it asks a person before it changes ads. Null when Zernio's answer does not say it. */
  asks: boolean | null;
  accounts: Array<{ accountId: string; adAccountId: string }>;
  /** Whether `accounts` holds every ad account of the rule. */
  allAccounts: boolean;
}

function kindOf(steps: LooseRule['steps']): Pick<RuleForStop, 'automatic' | 'asks'> {
  const read = steps?.filter((step) => step !== null) ?? [];
  // Zernio takes an approval only before the first change, so one approval says that the rule asks.
  if (asksFirst({ steps: read })) return { automatic: false, asks: true };
  if (!steps || read.length < steps.length) return { automatic: null, asks: null };
  return { automatic: isAutomatic({ steps: read }), asks: false };
}

function forStop(row: unknown): RuleForStop {
  const { id, name, status, steps, subjects } = ruleSchema.parse(row);
  const entries = subjects?.adAccounts ?? [];
  const accounts = entries.filter((entry) => entry !== null);
  return {
    id,
    name: name ?? id,
    // A status that is not known can be "on".
    on: status !== 'paused' && status !== 'draft',
    ...kindOf(steps),
    accounts,
    allAccounts: accounts.length > 0 && accounts.length === entries.length,
  };
}

const BUSY_WAIT_SECONDS = 5;
const isBusy = (error: unknown): error is ApiError => error instanceof ApiError && error.code === ErrorCodes.TEMPORARILY_UNAVAILABLE;
const freeAt = (busy: ApiError) => Date.now() + (busy.retryAfterSeconds ?? BUSY_WAIT_SECONDS) * 1000;
const sleepUntil = (time: number) => new Promise((resolve) => setTimeout(resolve, time - Date.now()));

/** Asks again when Zernio is busy, after the time that Zernio says. The last "busy" is the answer when that time is after `until`. */
async function whenFree<T>({ call, until }: { call: () => Promise<T>; until: number }): Promise<T> {
  for (;;) {
    try {
      return await call();
    } catch (error) {
      if (!isBusy(error)) throw error;
      const from = freeAt(error);
      if (from >= until) throw error;
      await sleepUntil(from);
    }
  }
}

/** One rule of Zernio's list. `rule` is null when a field that the pages need is not there, or has another form. */
export interface ReadRule {
  seen: RuleForStop;
  rule: Automation | null;
}
const readRule = (row: unknown): ReadRule => ({ seen: forStop(row), rule: automationSchema.safeParse(row).data ?? null });

/**
 * Every ad rule of Zernio, with no upper limit. `complete` is false when a later page did not come before `until`: the rules of the pages
 * before it are there. It throws when the first page fails: then no rule is known.
 */
export async function readAllRules({
  api,
  until,
}: {
  api: ZernioRulesApi;
  until: number;
}): Promise<{ rules: ReadRule[]; complete: boolean }> {
  const rules: ReadRule[] = [];
  const asked = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await whenFree({
      until,
      call: () => api({ method: 'GET', path: '/automations', query: { kind: 'ad_rule', limit: '100', cursor }, schema: pageSchema }),
    }).catch((error: unknown) => {
      if (!cursor || !(error instanceof ApiError)) throw error;
      return null;
    });
    if (!page?.pagination) return { rules: [...rules, ...(page?.data ?? []).map(readRule)], complete: false };
    rules.push(...page.data.map(readRule));
    cursor = page.pagination.nextCursor || undefined;
    // The same cursor again would go round without an end.
    if (cursor && (asked.has(cursor) || Date.now() >= until)) return { rules, complete: false };
    if (cursor) asked.add(cursor);
  } while (cursor);
  return { rules, complete: true };
}

/** The same read, for a stop. */
export async function readRulesForStop(input: Parameters<typeof readAllRules>[0]): Promise<{ rules: RuleForStop[]; complete: boolean }> {
  const { rules, complete } = await readAllRules(input);
  return { rules: rules.map(({ seen }) => seen), complete };
}

/** Few at a time: a pause that waits in a queue would lose its time to answer. */
const AT_A_TIME = 5;

/**
 * Runs `pause` for each rule and says for each whether it worked. One that fails holds back none of the others. When Zernio is busy, all
 * wait as long as Zernio says, and go on. No pause starts after `until`.
 */
export async function pauseEach<T>({
  rules,
  pause,
  until,
}: {
  rules: readonly T[];
  pause: (rule: T) => Promise<void>;
  until: number;
}): Promise<boolean[]> {
  const done = rules.map(() => false);
  let next = 0;
  /** No pause starts before this time. */
  let from = 0;
  const work = async () => {
    while (next < rules.length) {
      const index = next++;
      for (;;) {
        const now = Date.now();
        if (Math.max(from, now) >= until) return;
        if (from > now) {
          await sleepUntil(from);
          continue;
        }
        try {
          await pause(rules[index]!);
          done[index] = true;
          break;
        } catch (error) {
          if (!isBusy(error)) break;
          from = Math.max(from, freeAt(error));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: AT_A_TIME }, work));
  return done;
}
