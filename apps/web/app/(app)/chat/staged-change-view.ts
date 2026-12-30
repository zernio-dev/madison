import { formatMoney } from '@/components/ads/changes/change-fields';
import { getHierarchyLabel } from '@/libs/ads/config';
import { AD_PLATFORM_LABELS } from '@/libs/dashboards/chart-style';
import { actionOfChange, budgetTotals, keywordWriteOf, type BudgetTotal } from './ad-change-summary';
import type { StagedAdChange } from './ad-change-tree';

export type Decision = 'approve' | 'reject';

/**
 * Where one change stands in a batch run here: still to go, being sent, taken and in progress, done, or refused with a reason. `mayBeSent`: nobody can say if it reached the ad network. `notSent`: it was held back before that.
 */
export type RowState =
  | { kind: 'waiting'; decision: Decision }
  | { kind: 'running'; decision: Decision }
  | { kind: 'started'; decision: Decision }
  | { kind: 'done'; decision: Decision }
  | { kind: 'failed'; decision: Decision; message: string; mayBeSent?: boolean; notSent?: boolean };

export type ChipKind =
  | 'staged'
  | 'queued'
  | 'confirming'
  | 'in_progress'
  | 'confirmed'
  | 'discarding'
  | 'discarded'
  | 'failed'
  | 'expired'
  | 'approval';

export interface Chip {
  kind: ChipKind;
  label: string;
  variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
  /** The reason of a failed change, in plain words. */
  error: string | null;
}

const CHIPS: Record<ChipKind, Omit<Chip, 'error' | 'kind'>> = {
  staged: { label: 'Staged', variant: 'neutral' },
  queued: { label: 'Queued', variant: 'neutral' },
  confirming: { label: 'Confirming', variant: 'info' },
  in_progress: { label: 'In progress', variant: 'info' },
  confirmed: { label: 'Confirmed', variant: 'success' },
  discarding: { label: 'Discarding', variant: 'info' },
  discarded: { label: 'Discarded', variant: 'neutral' },
  failed: { label: 'Failed', variant: 'danger' },
  expired: { label: 'Expired', variant: 'warning' },
  approval: { label: 'Needs approval', variant: 'warning' },
};

const chip = (kind: ChipKind, error: string | null = null): Chip => ({ kind, ...CHIPS[kind], error });

/** Zernio's own status of a change (API v2), when it says one; null on API v1, where every listed change is staged. */
function statusKind({ change, now }: { change: StagedAdChange; now: number }): ChipKind | null {
  const status = change.status?.toLowerCase() ?? null;
  if (status === 'confirming' || status === 'confirmed' || status === 'failed' || status === 'expired') return status;
  if (status?.includes('approval')) return 'approval';
  const expires = change.expiresAt ? Date.parse(change.expiresAt) : Number.NaN;
  if (Number.isFinite(expires) && expires <= now) return 'expired';
  return null;
}

/**
 * The chip of one change: what this panel is doing with it now wins, then Zernio's status, then staged. A failed one
 * carries its reason in plain words.
 */
export function chipOf({ change, state, now }: { change: StagedAdChange; state: RowState | undefined; now: number }): Chip {
  if (state?.kind === 'waiting') return chip('queued');
  if (state?.kind === 'started') return chip('in_progress');
  if (state?.kind === 'running') return chip(state.decision === 'approve' ? 'confirming' : 'discarding');
  if (state?.kind === 'done') return chip(state.decision === 'approve' ? 'confirmed' : 'discarded');
  if (state?.kind === 'failed') return chip('failed', plainError(state.message));
  const kind = statusKind({ change, now });
  if (kind === 'failed') return chip('failed', plainError(change.errorMessage ?? ''));
  return chip(kind ?? 'staged');
}

/** Why a change in view is not in the selection's count, in the words of the selection bar. */
const PAST_DECIDING: Partial<Record<ChipKind, string>> = {
  failed: 'failed',
  expired: 'expired',
  confirming: 'being written',
  confirmed: 'already confirmed',
};

/**
 * The lines under "N of M changes selected" that say where the other changes went: the ones in view that cannot be decided
 * here, by why, and the ones left unticked because Zernio did not give their values. So the count of the list and the count
 * of the selection always add up.
 */
export function selectionNotes({
  inView,
  selectable,
  picked,
  now,
  decided,
}: {
  inView: StagedAdChange[];
  selectable: StagedAdChange[];
  picked: StagedAdChange[];
  now: number;
  /** Decided by a batch of this panel, before the list is read again. */
  decided: (change: StagedAdChange) => boolean;
}): string[] {
  const open = new Set(selectable.map(({ id }) => id));
  const why = new Map<string, number>();
  for (const change of inView) {
    if (open.has(change.id)) continue;
    const kind = statusKind({ change, now });
    const word = decided(change) ? 'decided just now' : ((kind && PAST_DECIDING[kind]) ?? 'not open to a decision');
    why.set(word, (why.get(word) ?? 0) + 1);
  }
  const notes: string[] = [];
  const past = [...why.values()].reduce((sum, count) => sum + count, 0);
  if (past > 0) notes.push(`${past} cannot be decided here: ${[...why].map(([word, count]) => `${count} ${word}`).join(', ')}.`);
  const ticked = new Set(picked.map(({ id }) => id));
  const unread = selectable.filter((change) => change.unread && !ticked.has(change.id)).length;
  if (unread > 0)
    notes.push(
      `${unread} not ticked: Zernio did not give ${unread === 1 ? 'its' : 'their'} values. ${unread === 1 ? 'It' : 'They'} cannot be confirmed now.`,
    );
  return notes;
}

/**
 * Whether staff can still confirm or discard the change: Zernio's status says it waits (or needs approval), or says
 * nothing. A change that failed, expired or is being written is past deciding here.
 */
export const isDecidable = ({ change, now }: { change: StagedAdChange; now: number }) => {
  const kind = statusKind({ change, now });
  return kind === null || kind === 'approval';
};

const BY_STATUS: Record<number, string> = {
  400: 'Zernio refused this change as it is. Ask Madison to stage it again.',
  401: 'Your login ended. Log in again, then try once more.',
  403: 'You may not decide this change.',
  404: 'This change is gone. Someone may have decided it already.',
  409: 'The object changed since Madison staged this. Ask Madison to stage it again.',
  503: 'Madison is busy. Try again in a minute.',
};

/**
 * A refusal in words staff can act on. Zernio's own message stays as it is: it names the field and the limit. Only an
 * empty message, a bare HTTP status or a dropped connection is put in words here.
 */
export function plainError(message: string): string {
  const text = message.trim();
  if (!text) return 'The change failed, and no reason was given. Check the ad account before you try again.';
  if (/failed to fetch|networkerror|load failed/i.test(text))
    return 'The connection dropped. Check the ad account before you try again: the change may be done.';
  const bare = /^Request failed \((\d{3})\)\.?$/.exec(text);
  if (bare) {
    const status = Number(bare[1]);
    return (
      BY_STATUS[status] ??
      (status >= 500
        ? 'Zernio did not answer. Check the ad account before you try again.'
        : 'The change was refused, and no reason was given. Check the ad account before you try again.')
    );
  }
  return text;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const networkName = (platform: string) => `${AD_PLATFORM_LABELS[platform] ?? capitalize(platform)} Ads`;

const LEVEL_NUMBER = { campaign: 1, ad_group: 2, ad: 3 } as const;

/** "campaign", "ad set", "ad group": the network's word for the object the change acts on; null for a write at no level. */
export function objectWord(change: StagedAdChange): string | null {
  const level = change.level ?? 'other';
  return level === 'other' ? null : getHierarchyLabel(change.platform, LEVEL_NUMBER[level]).toLowerCase();
}

/**
 * What the confirm dialog says when the batch deletes something; null when it does not. A keyword that was removed can be
 * added again.
 */
export function deleteWarning(changes: StagedAdChange[]): string | null {
  const deletes = changes.filter((change) => actionOfChange(change) === 'delete' && !keywordWriteOf(change)).length;
  if (deletes === 0) return null;
  return deletes === changes.length ? 'This cannot be undone.' : 'A delete cannot be undone.';
}

/** What the composer starts with for "Ask Madison to change this": the change, named, and room for what to change. */
export function askText({ change, title }: { change: StagedAdChange; title: string }): string {
  const account = change.adAccountName ?? change.adAccountId;
  const word = objectWord(change);
  const name = change.targetName ?? change.ad?.name ?? change.adGroup?.name ?? change.campaign?.name ?? null;
  const on = name ? ` on the ${word ?? 'object'} "${name}"` : '';
  return `Please change the staged change "${title}"${on} (${networkName(change.platform)}, ${account}) before I confirm it: `;
}

const signed = (amount: number, currency: string | null) =>
  `${amount > 0 ? '+' : amount < 0 ? '−' : '±'}${formatMoney(Math.abs(amount), currency)}`;

/** The net daily budget one total moves: new budgets, plus raises, less cuts. Edits with no value before are not in it. */
const dailyNet = (total: BudgetTotal) => total.added + total.raised - total.cut;

export interface BudgetImpact {
  /** One line per currency (or per ad account, when its currency is unknown). */
  lines: string[];
  /** What the lines leave out, in words. */
  notes: string[];
}

/**
 * The daily budget the selected changes add or take away, one line per currency: "+€45 a day (EUR)". A budget with no
 * value before, or of unknown type, is not summed: a note says how many.
 */
export function dailyBudgetImpact(changes: StagedAdChange[]): BudgetImpact {
  const totals = budgetTotals(changes);
  const lines = totals
    .filter((total) => total.type === 'daily' && total.creates + total.raises + total.cuts > 0)
    .map((total) => {
      const amount = `${signed(dailyNet(total), total.currency)} a day`;
      if (total.currency) return `Daily budget: ${amount} (${total.currency})`;
      const account = total.account ? (total.account.name ?? total.account.adAccountId) : 'one ad account';
      return `Daily budget in ${account}: ${amount} (currency unknown)`;
    });
  const unknownBefore = totals.filter((total) => total.type === 'daily').reduce((sum, total) => sum + total.editsWithoutBefore, 0);
  const unknownType = totals
    .filter((total) => total.type === null)
    .reduce((sum, total) => sum + total.creates + total.raises + total.cuts + total.editsWithoutBefore, 0);
  const lifetime = totals
    .filter((total) => total.type === 'lifetime')
    .reduce((sum, total) => sum + total.creates + total.raises + total.cuts + total.editsWithoutBefore, 0);
  const notes = [
    unknownBefore > 0
      ? `${unknownBefore} daily ${unknownBefore === 1 ? 'budget has' : 'budgets have'} no known value before: not in the sum.`
      : null,
    unknownType > 0 ? `${unknownType} ${unknownType === 1 ? 'budget is' : 'budgets are'} of unknown type: not in the sum.` : null,
    lifetime > 0 ? `${lifetime} lifetime ${lifetime === 1 ? 'budget changes' : 'budgets change'} too.` : null,
  ].filter((note): note is string => note !== null);
  return { lines, notes };
}

/** The text as a sentence: it ends with a full stop unless it ends with one already. */
const asSentence = (text: string) => {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

/**
 * The parts of a confirm dialog's text, one sentence each, so they never run together ("+€45.00 a day (EUR) Daily budget: …"):
 * the dialog shows each on its own line. Empty parts drop out.
 */
export const confirmLines = (parts: ReadonlyArray<string>): string[] => parts.filter((part) => part.trim() !== '').map(asSentence);

/** The most chats that a change names. */
const NAMED_CHATS = 3;

/** What a change says when another chat also staged one for its campaign; null when none did. */
export function alsoInText({ alsoIn = [] }: Pick<StagedAdChange, 'alsoIn'>): string | null {
  if (alsoIn.length === 0) return null;
  const names = alsoIn.slice(0, NAMED_CHATS).map((name) => `“${name}”`);
  const more = alsoIn.length - names.length;
  if (more > 0) names.push(`and ${more} more`);
  return `${alsoIn.length === 1 ? 'Another chat also has a change' : 'Other chats also have changes'} for this campaign: ${names.join(', ')}.`;
}

/** What the service says when it is not sure which bid strategy a Google campaign has now (`strategy in use`, a sentence and no value). */
export const strategyNote = ({ diff }: Pick<StagedAdChange, 'diff'>): string | null => {
  const entry = diff.find((line) => line.field === 'strategy in use' && !line.beforeAvailable);
  return typeof entry?.after === 'string' ? entry.after : null;
};

/** The warnings of a change that its confirm dialog shows too. */
export const changeNotes = (change: Pick<StagedAdChange, 'alsoIn' | 'diff'>): string[] =>
  [alsoInText(change), strategyNote(change)].filter((text) => text !== null);
