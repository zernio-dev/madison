import type { AdChangeLevel } from '@madison/core/ads/zernio-reads';
import type { StagedAdChange } from './ad-change-tree';

/** What a staged change does to its object. */
export type ChangeAction = 'create' | 'edit' | 'pause' | 'resume' | 'delete';

/** How the list tags an object, from the changes to the object itself. */
export type ObjectTag = 'new' | 'changed' | 'removed';

/** What the summary counts: the three levels, the keywords and negative keywords a batch writes, and other writes. */
export type CountKind = 'campaign' | 'ad_group' | 'ad' | 'keyword' | 'negative_keyword' | 'other';

export const COUNT_KINDS: CountKind[] = ['campaign', 'ad_group', 'ad', 'keyword', 'negative_keyword', 'other'];
export const CHANGE_ACTIONS: ChangeAction[] = ['create', 'edit', 'pause', 'resume', 'delete'];

export type ActionCounts = Record<ChangeAction, number>;

/**
 * Objects, not changes: a campaign with a budget edit and a bidding edit is one edited campaign. Keywords count one by
 * one; a write at no level counts once per change.
 */
export interface ChangeCounts {
  byAction: Record<CountKind, ActionCounts>;
  /** Per kind, whatever they do: a campaign paused and renamed counts once. */
  byKind: Record<CountKind, number>;
}

export interface AccountSummary {
  key: string;
  platform: string;
  adAccountId: string;
  name: string | null;
  currency: string | null;
  /** Changes, as the publish button counts them. */
  total: number;
  counts: ChangeCounts;
}

export interface NetworkSummary {
  platform: string;
  total: number;
  counts: ChangeCounts;
}

export type BudgetType = 'daily' | 'lifetime';

/**
 * The budget a batch adds or changes, in one currency and of one budget type. When the currency is unknown, a total
 * holds the budgets of one ad account only, so amounts in two currencies are never added together.
 */
export interface BudgetTotal {
  key: string;
  /** What its amounts are counted in: one currency, or one ad account when the currency is unknown. Totals that share it show together. */
  unit: string;
  /** ISO 4217 code; null when neither the ad account nor the change names it. */
  currency: string | null;
  /** The ad account, only when `currency` is null. */
  account: { platform: string; adAccountId: string; name: string | null } | null;
  /**
   * Null when unknown: Zernio leaves an unchanged budget type out of an edit's diff, and the synced object the edit acts
   * on did not say either. A total of unknown type may mix daily and lifetime budgets, so it is shown without sums.
   */
  type: BudgetType | null;
  /** The sum of the budgets new objects get. */
  added: number;
  /** How many new objects bring a budget. */
  creates: number;
  /**
   * The edited budgets whose value before is known: what the raises add and what the cuts take away (a positive
   * amount), apart, never netted.
   */
  raised: number;
  raises: number;
  cut: number;
  cuts: number;
  /** Budget edits whose value before is unknown, so they are in neither `raised` nor `cut`. */
  editsWithoutBefore: number;
  /** The sum of the new values of those edits. */
  newValueWithoutBefore: number;
}

export interface AdChangeBatchSummary {
  total: number;
  counts: ChangeCounts;
  networks: NetworkSummary[];
  accounts: AccountSummary[];
  budgets: BudgetTotal[];
}

const DELETED_STATUSES = new Set(['removed', 'deleted', 'archived', 'cancelled']);
const PAUSED_STATUSES = new Set(['paused']);
const LIVE_STATUSES = new Set(['active', 'enabled']);

const levelOf = (change: StagedAdChange): AdChangeLevel => change.level ?? 'other';

const entryOf = (change: StagedAdChange, ...fields: string[]) => change.diff.find((entry) => fields.includes(entry.field));

/**
 * The fields a change writes. For a write staged as its request, Zernio also puts the path's values in the diff (so a
 * delete shows its object): `keywordId` of `keywords/{keywordId}` names the keyword, it does not change it.
 */
function writtenFields(change: StagedAdChange): string[] {
  const path = change.request?.path ?? '';
  return change.diff.map((entry) => entry.field).filter((field) => !path.includes(`{${field}}`));
}

/**
 * What a change does. A create creates. A write staged as a DELETE request deletes, and so does a change that sets the
 * status to removed, whatever else it writes. A change that only sets the status pauses or resumes. Anything else edits.
 */
export function actionOfChange(change: StagedAdChange): ChangeAction {
  if (change.creates) return 'create';
  if (change.request?.method.toUpperCase() === 'DELETE') return 'delete';
  const status = entryOf(change, 'status')?.after;
  const key = typeof status === 'string' ? status.toLowerCase() : null;
  if (key && DELETED_STATUSES.has(key)) return 'delete';
  if (key && writtenFields(change).length === 1) {
    if (PAUSED_STATUSES.has(key)) return 'pause';
    if (LIVE_STATUSES.has(key)) return 'resume';
  }
  return 'edit';
}

/**
 * New when a change creates the object, removed when one deletes it, changed for any other change; null with no change
 * (a parent shown for its children). A write at no level acts inside the object: adding keywords never makes it new.
 */
export function tagOfChanges(changes: StagedAdChange[]): ObjectTag | null {
  if (changes.length === 0) return null;
  const actions = changes.filter((change) => levelOf(change) !== 'other').map(actionOfChange);
  if (actions.includes('create')) return 'new';
  if (actions.includes('delete')) return 'removed';
  return 'changed';
}

/** One thing a change does to one object, or to `count` keywords. */
interface CountUnit {
  kind: CountKind;
  action: ChangeAction;
  /** The same object under the same action counts once, however many changes act on it. */
  key: string;
  count: number;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

const listLength = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

/**
 * The keyword writes Zernio stages as their request, by operation: which kind of keyword, what they do, and which body
 * lists hold the keywords (`add` and `remove` on an edit of a list). With no list, the write acts on one keyword by id.
 */
const KEYWORD_OPERATIONS: Record<string, { kind: CountKind; lists: { field: string; action: ChangeAction }[] | ChangeAction }> = {
  addAdKeywords: { kind: 'keyword', lists: [{ field: 'keywords', action: 'create' }] },
  // One keyword by its id. Zernio's keyword routes also act on an ad group's negative keywords; without a read the
  // summary cannot tell, so these count as keywords.
  updateAdKeyword: { kind: 'keyword', lists: 'edit' },
  removeAdKeyword: { kind: 'keyword', lists: 'delete' },
  createAdNegativeKeywordList: { kind: 'negative_keyword', lists: [{ field: 'keywords', action: 'create' }] },
  editCampaignNegativeKeywords: {
    kind: 'negative_keyword',
    lists: [
      { field: 'add', action: 'create' },
      { field: 'remove', action: 'delete' },
    ],
  },
  replaceCampaignNegativeKeywords: { kind: 'negative_keyword', lists: [{ field: 'keywords', action: 'edit' }] },
  editAdNegativeKeywordListKeywords: {
    kind: 'negative_keyword',
    lists: [
      { field: 'add', action: 'create' },
      { field: 'remove', action: 'delete' },
    ],
  },
  replaceAdNegativeKeywordListKeywords: { kind: 'negative_keyword', lists: [{ field: 'keywords', action: 'edit' }] },
};

/** Which keywords a write adds, edits or removes, when it does nothing else; null for any other write. */
export function keywordWriteOf(change: StagedAdChange): 'keyword' | 'negative_keyword' | null {
  const operation = change.request?.operation;
  if (!operation || !Object.hasOwn(KEYWORD_OPERATIONS, operation)) return null;
  const { kind } = KEYWORD_OPERATIONS[operation];
  return kind === 'negative_keyword' || entryOf(change, 'negative')?.after === true ? 'negative_keyword' : 'keyword';
}

export const isKeywordWrite = (change: StagedAdChange): boolean => keywordWriteOf(change) !== null;

/** The keyword lists the body of a new ad can carry (Zernio's `/v1/ads/create`, for a Google search campaign it makes). */
const CREATE_KEYWORD_LISTS: { field: string; kind: CountKind }[] = [
  { field: 'keywords', kind: 'keyword' },
  { field: 'negativeKeywords', kind: 'negative_keyword' },
  { field: 'campaignNegativeKeywords', kind: 'negative_keyword' },
];

function keywordUnits(change: StagedAdChange): CountUnit[] | null {
  const spec = change.request ? KEYWORD_OPERATIONS[change.request.operation] : undefined;
  if (!spec) return null;
  const key = `change:${change.id}`;
  if (typeof spec.lists === 'string') {
    // The change's target is the keyword (Zernio's own id for it): two changes to one keyword count it once.
    const action = spec.lists === 'edit' ? actionOfChange(change) : spec.lists;
    return [{ kind: spec.kind, action, key: change.targetId ? `keyword:${change.targetId}` : key, count: 1 }];
  }
  // `addAdKeywords` with `negative: true` adds negative keywords.
  const kind = spec.kind === 'keyword' && entryOf(change, 'negative')?.after === true ? 'negative_keyword' : spec.kind;
  const units = spec.lists
    .map(({ field, action }) => ({ kind, action, key: `${key}|${field}`, count: listLength(entryOf(change, field)?.after) }))
    .filter((unit) => unit.count > 0);
  return units.length > 0 ? units : null;
}

/**
 * What one change counts as. A change counts for the object it acts on. A new ad whose request names no ad set makes
 * its own ad set, and with no campaign either, its own campaign (Zernio's `/v1/ads/create`, as its
 * `createdHierarchyLevels` says); those count as created too, and a Meta ad with several `creatives` makes one ad each.
 * Its keyword lists count keyword by keyword. A keyword write counts its keywords, not as an other change.
 */
function unitsOf(change: StagedAdChange): CountUnit[] {
  const account = `${change.platform}|${change.adAccountId}`;
  const keywords = keywordUnits(change);
  if (keywords) return keywords.map((unit) => ({ ...unit, key: `${account}|${unit.key}` }));
  const level = levelOf(change);
  const action = actionOfChange(change);
  const object = change.creates || !change.targetId ? `change:${change.id}` : `id:${change.targetId}`;
  // Without its values (`unread`, or an empty diff on Zernio's API v1) nothing more can be told from a change.
  const readable = !change.unread && change.diff.length > 0;
  const ads = change.type === 'ad_create' ? Math.max(1, listLength(entryOf(change, 'creatives')?.after)) : 1;
  const units: CountUnit[] = [
    { kind: level, action, key: `${account}|${level}|${level === 'other' ? `change:${change.id}` : object}`, count: ads },
  ];
  if (!change.creates || change.type !== 'ad_create' || !readable) return units;
  const after = (field: string) => text(entryOf(change, field)?.after);
  const ownAdSet = !after('adSetId') && !after('adGroupId') && !after('platformAdSetId');
  const ownCampaign = ownAdSet && !after('campaignId') && !after('platformCampaignId') && !after('existingCampaignId');
  if (ownAdSet) units.push({ kind: 'ad_group', action: 'create', key: `${account}|ad_group|with:${change.id}`, count: 1 });
  if (ownCampaign) units.push({ kind: 'campaign', action: 'create', key: `${account}|campaign|with:${change.id}`, count: 1 });
  for (const { field, kind } of CREATE_KEYWORD_LISTS) {
    const count = listLength(entryOf(change, field)?.after);
    if (count > 0) units.push({ kind, action: 'create', key: `${account}|${field}|${change.id}`, count });
  }
  return units;
}

const emptyActions = (): ActionCounts => ({ create: 0, edit: 0, pause: 0, resume: 0, delete: 0 });

const emptyByKind = <T>(make: () => T): Record<CountKind, T> => ({
  campaign: make(),
  ad_group: make(),
  ad: make(),
  keyword: make(),
  negative_keyword: make(),
  other: make(),
});

/** Adds the units up, each object once per action, and once per kind whatever it does. */
function tally(units: CountUnit[]): ChangeCounts {
  const perAction = new Map<string, CountUnit>();
  const perKind = new Map<string, CountUnit>();
  for (const unit of units) {
    perAction.set(`${unit.kind}|${unit.action}|${unit.key}`, unit);
    perKind.set(`${unit.kind}|${unit.key}`, unit);
  }
  const counts: ChangeCounts = { byAction: emptyByKind(emptyActions), byKind: emptyByKind(() => 0) };
  for (const unit of perAction.values()) counts.byAction[unit.kind][unit.action] += unit.count;
  for (const unit of perKind.values()) counts.byKind[unit.kind] += unit.count;
  return counts;
}

/** The objects (and keywords) the changes act on, per kind and action. */
export const countChanges = (changes: StagedAdChange[]): ChangeCounts => tally(changes.flatMap(unitsOf));

/** The objects of one kind, whatever they do. */
export const countOfKind = (counts: ChangeCounts, kind: CountKind) => counts.byKind[kind];

/** The objects one action acts on, whatever their kind. */
export const countOfAction = (counts: ChangeCounts, action: ChangeAction) =>
  COUNT_KINDS.reduce((sum, kind) => sum + counts.byAction[kind][action], 0);

const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const budgetType = (value: unknown): BudgetType | null => {
  const key = typeof value === 'string' ? value.toLowerCase() : null;
  return key === 'daily' || key === 'lifetime' ? key : null;
};

const currencyCode = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : null;

interface BudgetMove {
  type: BudgetType | null;
  /** The budget a new object gets. */
  added: number | null;
  /** An edit: its new value, and its value before when known. */
  after: number | null;
  before: number | null;
}

/**
 * The budget one change writes. An edit writes `budget.amount` and `budget.type` (Zernio's update bodies); a create
 * writes `budgetAmount` and `budgetType` (its create bodies). A budget whose type changes has no comparable value
 * before, so its edit counts without a delta.
 */
function budgetMoveOf(change: StagedAdChange): BudgetMove | null {
  const amount = entryOf(change, 'budget.amount', 'budgetAmount');
  const after = number(amount?.after);
  if (!amount || after === null) return null;
  const typeEntry = entryOf(change, 'budget.type', 'budgetType');
  // A create with an amount and no type gets a daily budget, as Zernio fills it when the create runs.
  // An edit that keeps its type leaves it out of the diff: the synced object still has it.
  const type = budgetType(typeEntry?.after) ?? (change.creates ? 'daily' : budgetType(change.targetBudgetType));
  if (change.creates) return { type, added: after, after: null, before: null };
  // An edit to the same amount moves nothing. On Zernio's API v2 such an amount comes with no value before: the stored
  // one can be older than the network's, so it counts as an edit with its value before unknown.
  if (amount.beforeAvailable && number(amount.before) === after) return null;
  const typeChanged = typeEntry !== undefined && typeEntry.beforeAvailable && budgetType(typeEntry.before) !== type;
  const before = amount.beforeAvailable && !typeChanged ? number(amount.before) : null;
  return { type, added: null, after, before };
}

function budgetTotalOf({
  totals,
  change,
  type,
}: {
  totals: Map<string, BudgetTotal>;
  change: StagedAdChange;
  type: BudgetType | null;
}): BudgetTotal {
  // The ad account's currency first; a create that states its own (a Meta ad with its own ad set) says it too.
  const currency = currencyCode(change.adAccountCurrency) ?? currencyCode(entryOf(change, 'currency')?.after);
  const unit = currency ? `currency:${currency}` : `account:${change.platform}|${change.adAccountId}`;
  const key = `${unit}|${type ?? 'unknown'}`;
  const existing = totals.get(key);
  if (existing) return existing;
  const total: BudgetTotal = {
    key,
    unit,
    currency,
    type,
    account: currency ? null : { platform: change.platform, adAccountId: change.adAccountId, name: change.adAccountName ?? null },
    added: 0,
    creates: 0,
    raised: 0,
    raises: 0,
    cut: 0,
    cuts: 0,
    editsWithoutBefore: 0,
    newValueWithoutBefore: 0,
  };
  totals.set(key, total);
  return total;
}

/** The budgets the changes add or change, by currency (or ad account, when the currency is unknown) and budget type. */
export function budgetTotals(changes: StagedAdChange[]): BudgetTotal[] {
  const totals = new Map<string, BudgetTotal>();
  for (const change of changes) {
    const move = budgetMoveOf(change);
    if (!move) continue;
    const total = budgetTotalOf({ totals, change, type: move.type });
    if (move.added !== null) {
      total.added += move.added;
      total.creates += 1;
    } else if (move.after !== null && move.before !== null && move.after > move.before) {
      total.raised += move.after - move.before;
      total.raises += 1;
    } else if (move.after !== null && move.before !== null) {
      total.cut += move.before - move.after;
      total.cuts += 1;
    } else if (move.after !== null) {
      total.editsWithoutBefore += 1;
      total.newValueWithoutBefore += move.after;
    }
  }
  return [...totals.values()];
}

/** Everything the summary at the top of a batch shows: objects per kind and action, per network and per ad account, and the budget totals. */
export function summarizeAdChanges(changes: StagedAdChange[]): AdChangeBatchSummary {
  const networks = new Map<string, { platform: string; changes: StagedAdChange[] }>();
  const accounts = new Map<
    string,
    { key: string; platform: string; adAccountId: string; name: string | null; currency: string | null; changes: StagedAdChange[] }
  >();
  for (const change of changes) {
    const network = networks.get(change.platform) ?? { platform: change.platform, changes: [] };
    network.changes.push(change);
    networks.set(change.platform, network);
    const key = `${change.platform}|${change.adAccountId}`;
    const account = accounts.get(key) ?? {
      key,
      platform: change.platform,
      adAccountId: change.adAccountId,
      name: null,
      currency: null,
      changes: [],
    };
    account.changes.push(change);
    account.name ??= change.adAccountName ?? null;
    account.currency ??= change.adAccountCurrency ?? null;
    accounts.set(key, account);
  }
  return {
    total: changes.length,
    counts: countChanges(changes),
    networks: [...networks.values()].map(({ platform, changes: own }) => ({ platform, total: own.length, counts: countChanges(own) })),
    accounts: [...accounts.values()].map(({ changes: own, ...account }) => ({ ...account, total: own.length, counts: countChanges(own) })),
    budgets: budgetTotals(changes),
  };
}

const VERBS: Record<ChangeAction, string> = { create: 'Creates', edit: 'Edits', pause: 'Pauses', resume: 'Resumes', delete: 'Deletes' };
const KEYWORD_VERBS: Record<ChangeAction, string> = {
  create: 'Adds',
  edit: 'Edits',
  pause: 'Pauses',
  resume: 'Resumes',
  delete: 'Removes',
};

const keywordNoun = (kind: 'keyword' | 'negative_keyword', count: number) =>
  `${kind === 'keyword' ? 'keyword' : 'negative keyword'}${count === 1 ? '' : 's'}`;

/** "a, b and c". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * The counts as short sentences, one per action, campaigns before ad groups before ads: "Creates 2 campaigns and
 * 5 ad groups.", "Pauses 3 ads."; then the keywords: "Adds 12 keywords."; then "Plus 2 other changes." for writes at
 * no level. `noun` names `count` objects of one level, as the network calls them.
 */
export function countSentences({
  counts,
  noun,
}: {
  counts: ChangeCounts;
  noun: (kind: Exclude<AdChangeLevel, 'other'>, count: number) => string;
}): string[] {
  const { byAction } = counts;
  const sentences = CHANGE_ACTIONS.flatMap((action) => {
    const parts = (['campaign', 'ad_group', 'ad'] as const)
      .filter((kind) => byAction[kind][action] > 0)
      .map((kind) => `${byAction[kind][action]} ${noun(kind, byAction[kind][action])}`);
    return parts.length > 0 ? [`${VERBS[action]} ${joinWords(parts)}.`] : [];
  });
  for (const action of CHANGE_ACTIONS) {
    const parts = (['keyword', 'negative_keyword'] as const)
      .filter((kind) => byAction[kind][action] > 0)
      .map((kind) => `${byAction[kind][action]} ${keywordNoun(kind, byAction[kind][action])}`);
    if (parts.length > 0) sentences.push(`${KEYWORD_VERBS[action]} ${joinWords(parts)}.`);
  }
  const other = countOfKind(counts, 'other');
  const changes = other === 1 ? 'change' : 'changes';
  const levels = `${noun('campaign', 1)}, ${noun('ad_group', 1)} or ${noun('ad', 1)}`;
  if (other > 0)
    sentences.push(sentences.length > 0 ? `Plus ${other} other ${changes}.` : `Makes ${other} ${changes}, none to a whole ${levels}.`);
  return sentences;
}
