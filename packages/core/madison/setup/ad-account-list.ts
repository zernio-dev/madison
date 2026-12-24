import { z } from 'zod';
import { type ZernioApi, zernioApiKey, zernioV2 } from '../../zernio-api';
import type { MadisonPlatform } from '../config';
import { workspaceContext } from '../workspace-context';
import type { AdAccountChoice } from './connect-contract';

/** Zernio's names: `google` and `facebook` are the ad accounts that a `googleads` or `metaads` connection reaches. */
const AD_ACCOUNT_PLATFORM: Record<MadisonPlatform, string> = { google: 'google', meta: 'facebook' };
export const PAGE = 100;
/** More pages than any company has, so a wrong cursor cannot run forever. */
const MAX_PAGES = 10;

export const pagination = z.object({ nextCursor: z.string().nullable() });
const adAccountsSchema = z.object({
  data: z.array(
    z.object({
      platformAdAccountId: z.string(),
      name: z.string().nullable(),
      businessName: z.string().nullable(),
      currency: z.string().nullable(),
      timezone: z.string().nullable(),
    }),
  ),
  pagination,
});

export async function pages<T>(
  read: (cursor: string | undefined) => Promise<{ data: T[]; pagination: { nextCursor: string | null } }>,
  {
    onCut,
    isEnough,
  }: {
    /** Called when the list is not whole: it has more pages than this reads, or a later page failed (`error`). Without it, a failure is thrown. */
    onCut?: (error?: unknown) => void;
    /** No page is read after the one that has what the caller looks for. */
    isEnough?: (page: T[]) => boolean;
  } = {},
): Promise<T[]> {
  const found: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    let answer: Awaited<ReturnType<typeof read>>;
    try {
      answer = await read(cursor);
    } catch (error) {
      if (page === 0 || !onCut) throw error;
      onCut(error);
      return found;
    }
    const {
      data,
      pagination: { nextCursor },
    } = answer;
    found.push(...data);
    if (!nextCursor || isEnough?.(data)) return found;
    cursor = nextCursor;
  }
  onCut?.();
  return found;
}

/** The ad accounts that one connection reaches. `until`: the pages up to the one with this ad account. */
export async function adAccountsOf(
  zernio: ZernioApi,
  platform: MadisonPlatform,
  connectionId: string,
  { onCut, until }: { onCut?: (error?: unknown) => void; until?: string } = {},
): Promise<AdAccountChoice[]> {
  // madison.yaml has a Google id with no dashes.
  const idOf = (id: string) => (platform === 'google' ? id.replace(/\D/g, '') : id);
  const rows = await pages(
    (cursor) =>
      zernio.get('/ad-accounts', { connectionId, platform: AD_ACCOUNT_PLATFORM[platform], limit: PAGE, cursor }, adAccountsSchema),
    { onCut, isEnough: until === undefined ? undefined : (page) => page.some((row) => idOf(row.platformAdAccountId) === until) },
  );
  return rows.map(({ platformAdAccountId, name, businessName, currency, timezone }) => ({
    connectionId,
    name,
    businessName,
    currency,
    timeZone: timezone,
    customerId: idOf(platformAdAccountId),
  }));
}

const KNOWN_FOR_MS = 10 * 60 * 1000;
const UNKNOWN_FOR_MS = 60 * 1000;
/** The name is only for the look of a row: the page does not wait longer than this for it. */
const WAIT_MS = 3000;
const known = new Map<string, { name: string | null; until: number }>();
/** Longer than every page of a long list takes. A hosted Madison can stop a read in the middle, and that one never ends. */
const READ_FOR_MS = 2 * 60 * 1000;
const reading = new Map<string, { read: Promise<string | null>; until: number }>();
/** Reads that the page already waited for, and gave up on: later looks do not wait for them again. */
const slow = new Set<string>();
/** With the workspace of a hosted Madison: one process serves many, and none gets a name that only another one's key can read. */
const keyOf = (platform: MadisonPlatform, connectionId: string, customerId: string) =>
  `${workspaceContext()?.workspaceId ?? ''}:${platform}:${connectionId}:${customerId}`;
const keep = (key: string, name: string | null, answered: boolean) =>
  known.set(key, { name, until: Date.now() + (answered && name ? KNOWN_FOR_MS : UNKNOWN_FOR_MS) });

/** The name that the person saw in the list when they chose the ad account: set-up shows it at once, with no look-up. */
export function rememberAdAccountName(platform: MadisonPlatform, connectionId: string, customerId: string, name: string | null): void {
  const clean = name?.trim() || null;
  keep(keyOf(platform, connectionId, customerId), clean, true);
}

/** The name that is known without a question to Zernio. `current`: no new look is needed now. */
export function knownAdAccountName(
  platform: MadisonPlatform,
  connectionId: string,
  customerId: string,
): { name: string | null; current: boolean } {
  const hit = known.get(keyOf(platform, connectionId, customerId));
  return { name: hit?.name ?? null, current: hit !== undefined && hit.until > Date.now() };
}

/**
 * The name of the ad account that Madison works on, as Zernio lists it. The settings hold the id and not the name, so it is read from
 * the list of the connection, one time in some minutes: the set-up page asks every few seconds, and a long list is many requests.
 * Null when Zernio does not list it or does not answer; when it is slow, the name that is out of date, if there is one, else null (the
 * read goes on and keeps its result). The page then shows the name of the connection. Calls for the same ad account share one read, until
 * it is too old to end (`READ_FOR_MS`): then a new one takes its place.
 */
export async function adAccountName(
  zernio: ZernioApi,
  platform: MadisonPlatform,
  connectionId: string,
  customerId: string,
  waitMs = WAIT_MS,
): Promise<string | null> {
  const key = keyOf(platform, connectionId, customerId);
  const hit = known.get(key);
  if (hit && hit.until > Date.now()) return hit.name;
  const isOn = (one: Promise<string | null>) => reading.get(key)?.read === one;
  const on = reading.get(key);
  let read = on && on.until > Date.now() ? on.read : undefined;
  if (!read) {
    slow.delete(key);
    const mine: Promise<string | null> = adAccountsOf(zernio, platform, connectionId, { until: customerId })
      .then(
        (list) => {
          const name = list.find((one) => one.customerId === customerId)?.name?.trim() || null;
          if (isOn(mine)) keep(key, name, true);
          return name;
        },
        () => {
          // A name that was good before stays while Zernio does not answer, and Madison tries again each minute.
          if (isOn(mine)) keep(key, hit?.name ?? null, false);
          return hit?.name ?? null;
        },
      )
      .finally(() => {
        if (isOn(mine)) {
          reading.delete(key);
          slow.delete(key);
        }
      });
    reading.set(key, { read: mine, until: Date.now() + READ_FOR_MS });
    read = mine;
  } else if (slow.has(key)) {
    return hit?.name ?? null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A name that is out of date is better than none while the page does not wait for a new one.
  const late = new Promise<string | null>((resolve) => {
    timer = setTimeout(() => resolve(hit?.name ?? null), waitMs);
  });
  try {
    const name = await Promise.race([read, late]);
    // The read that is still on after the wait: later looks do not wait for it again. (A read that ended has left `reading` already.)
    if (isOn(read)) slow.add(key);
    return name;
  } finally {
    clearTimeout(timer);
  }
}

/** A read of names for a list: the list does not wait long for its look. */
const NAME_TIMEOUT_MS = 10_000;

/**
 * The names of these ad accounts, by id, for the look of a list (the starter rules grouped by account). Each comes from the same kept
 * read as the set-up's, and waits at most a few seconds; a name that Zernio does not give is null, and the page shows the id.
 */
export async function adAccountNames(
  accounts: ReadonlyArray<{ platform: MadisonPlatform; socialAccountId: string; customerId: string }>,
  settings: Record<string, string | undefined> = process.env,
): Promise<Map<string, string | null>> {
  const key = zernioApiKey(settings);
  if (!key || accounts.length === 0) return new Map(accounts.map(({ customerId }) => [customerId, null]));
  const zernio = zernioV2(key, settings, { timeoutMs: NAME_TIMEOUT_MS });
  const names = await Promise.all(
    accounts.map(async ({ platform, socialAccountId, customerId }) => {
      try {
        return [customerId, await adAccountName(zernio, platform, socialAccountId, customerId)] as const;
      } catch {
        return [customerId, null] as const;
      }
    }),
  );
  return new Map(names);
}

/** For tests. */
export const forgetAdAccountNames = (): void => {
  known.clear();
  reading.clear();
  slow.clear();
};
