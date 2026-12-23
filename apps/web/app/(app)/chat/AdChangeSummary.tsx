'use client';

import { useState, type ReactNode } from 'react';
import type { AdChangeLevel } from '@madison/core/ads/zernio-reads';
import { formatMoney } from '@/components/ads/changes/change-fields';
import { ChevronDown } from '@/components/ui/icons';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { getHierarchyLabel } from '@/libs/ads/config';
import { PlatformTile, adNetworkKey } from '@/libs/platform-icons';
import {
  CHANGE_ACTIONS,
  COUNT_KINDS,
  countOfAction,
  countOfKind,
  countSentences,
  summarizeAdChanges,
  type AccountSummary,
  type BudgetTotal,
  type ChangeAction,
  type ChangeCounts,
  type CountKind,
  type NetworkSummary,
} from './ad-change-summary';
import type { StagedAdChange } from './ad-change-tree';
import { networkName } from './staged-change-view';

type LeveledKind = Exclude<AdChangeLevel, 'other'>;

const LEVEL_NUMBER: Record<LeveledKind, 1 | 2 | 3> = { campaign: 1, ad_group: 2, ad: 3 };

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * How the networks of a batch call `count` objects of one type: "ad groups" on Google, "ad sets" on Meta, "ad groups /
 * ad sets" for a batch on both.
 */
export function nounFor(platforms: string[]): (kind: LeveledKind, count: number) => string {
  return (kind, count) => {
    const words = [
      ...new Set(
        (platforms.length > 0 ? platforms : [undefined]).map((platform) => getHierarchyLabel(platform, LEVEL_NUMBER[kind]).toLowerCase()),
      ),
    ];
    return words.map((word) => (count === 1 ? word : `${word}s`)).join(' / ');
  };
}

/** The changes in sentences, for one network's words or a mix: "Creates 1 campaign and 2 ad groups. Pauses 3 ads." */
export function describeCounts({ counts, platforms }: { counts: ChangeCounts; platforms: string[] }): string {
  return countSentences({ counts, noun: nounFor(platforms) }).join(' ');
}

const ACTION_LABELS: Record<ChangeAction, string> = { create: 'Create', edit: 'Edit', pause: 'Pause', resume: 'Resume', delete: 'Delete' };

const OWN_LABELS: Partial<Record<CountKind, string>> = { keyword: 'Keywords', negative_keyword: 'Negative keywords', other: 'Other' };

function kindLabel(kind: CountKind, platforms: string[]): string {
  return OWN_LABELS[kind] ?? capitalize(nounFor(platforms)(kind as LeveledKind, 2));
}

/**
 * The counts as a table: one row per object type and one column per action that the batch has, with totals. It counts
 * objects, not changes: two edits to one campaign are one edited campaign, and an object paused and renamed counts once
 * in its row's total.
 */
function CountTable({ counts, platforms }: { counts: ChangeCounts; platforms: string[] }) {
  const kinds = COUNT_KINDS.filter((kind) => countOfKind(counts, kind) > 0);
  const total = kinds.reduce((sum, kind) => sum + countOfKind(counts, kind), 0);
  const actions = CHANGE_ACTIONS.filter((action) => countOfAction(counts, action) > 0);
  const cell = 'px-1.5 py-1 text-right tabular-nums';
  return (
    <table className="w-full type-body-14" aria-label="Objects by kind and action">
      <thead>
        <tr className="border-b border-border text-muted-foreground">
          <th scope="col" className="px-1.5 py-1 text-left font-normal">
            Objects
          </th>
          {actions.map((action) => (
            <th key={action} scope="col" className={`${cell} font-normal`}>
              {ACTION_LABELS[action]}
            </th>
          ))}
          {actions.length > 1 ? (
            <th scope="col" className={`${cell} font-normal`}>
              Total
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {kinds.map((kind) => (
          <tr key={kind} className="border-b border-border/60 last:border-0">
            <th scope="row" className="px-1.5 py-1 text-left font-normal text-foreground">
              {kindLabel(kind, platforms)}
            </th>
            {actions.map((action) => (
              <td key={action} className={`${cell} ${counts.byAction[kind][action] > 0 ? 'text-foreground' : 'text-muted-foreground'}`}>
                {counts.byAction[kind][action] > 0 ? counts.byAction[kind][action] : '–'}
              </td>
            ))}
            {actions.length > 1 ? <td className={`${cell} text-foreground`}>{countOfKind(counts, kind)}</td> : null}
          </tr>
        ))}
      </tbody>
      {kinds.length > 1 ? (
        <tfoot>
          <tr className="border-t border-border">
            <th scope="row" className="px-1.5 py-1 text-left font-normal text-muted-foreground">
              Total
            </th>
            {actions.map((action) => (
              <td key={action} className={`${cell} text-foreground`}>
                {countOfAction(counts, action)}
              </td>
            ))}
            {actions.length > 1 ? <td className={`${cell} type-label-14 text-foreground`}>{total}</td> : null}
          </tr>
        </tfoot>
      ) : null}
    </table>
  );
}

const accountLabel = (account: Pick<AccountSummary, 'name' | 'adAccountId'>) => account.name ?? account.adAccountId;

/** Each network, then each of its ad accounts when it has more than one, with what the batch does there. */
function WhereList({ networks, accounts }: { networks: NetworkSummary[]; accounts: AccountSummary[] }) {
  return (
    <ul className="space-y-1.5" aria-label="Changes by network and ad account">
      {networks.map((network) => {
        const own = accounts.filter((account) => account.platform === network.platform);
        const only = own.length === 1 ? own[0] : null;
        return (
          <li key={network.platform} className="space-y-1">
            <div className="flex min-w-0 items-start gap-2">
              <PlatformTile platform={adNetworkKey(network.platform)} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-baseline gap-1.5">
                  <span className="shrink-0 type-label-14 text-foreground">{networkName(network.platform)}</span>
                  {only ? (
                    <span className="min-w-0 break-words type-body-14 text-muted-foreground" title={accountLabel(only)}>
                      {accountLabel(only)}
                    </span>
                  ) : null}
                  <span className="ml-auto shrink-0 type-body-14 tabular-nums text-muted-foreground">
                    {plural(network.total, 'change', 'changes')}
                  </span>
                </p>
                <p className="type-body-14 text-muted-foreground">
                  {describeCounts({ counts: network.counts, platforms: [network.platform] })}
                </p>
              </div>
            </div>
            {only ? null : (
              <ul className="ml-7 space-y-1 border-l border-border pl-2" aria-label={`${networkName(network.platform)} ad accounts`}>
                {own.map((account) => (
                  <li key={account.key}>
                    <p className="flex min-w-0 items-baseline gap-1.5">
                      <span className="min-w-0 break-words type-label-14 text-foreground" title={accountLabel(account)}>
                        {accountLabel(account)}
                      </span>
                      <span className="ml-auto shrink-0 type-body-14 tabular-nums text-muted-foreground">
                        {plural(account.total, 'change', 'changes')}
                      </span>
                    </p>
                    <p className="type-body-14 text-muted-foreground">
                      {describeCounts({ counts: account.counts, platforms: [account.platform] })}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const TYPE_WORDS: Record<NonNullable<BudgetTotal['type']>, string> = { daily: 'daily ', lifetime: 'lifetime ' };

/** The heading of the budgets counted in one unit: a currency, or one ad account when the currency is unknown. */
export function budgetHeading(total: Pick<BudgetTotal, 'currency' | 'account'>): string {
  if (total.currency) return `Budgets in ${total.currency}`;
  const account = total.account
    ? `${networkName(total.account.platform)} ${total.account.name ?? total.account.adAccountId}`
    : 'an ad account';
  return `Budgets in ${account}, currency unknown`;
}

/**
 * What one budget total adds up, one line per kind of move; raises and cuts apart, never netted. A total of unknown
 * type may hold daily and lifetime budgets together, so it says how many budgets move and no sum.
 */
export function budgetLines(total: BudgetTotal): string[] {
  if (!total.type) {
    const parts = [
      total.creates > 0 ? `${plural(total.creates, 'new budget', 'new budgets')}` : null,
      total.raises > 0 ? `${total.raises} raised` : null,
      total.cuts > 0 ? `${total.cuts} cut` : null,
      total.editsWithoutBefore > 0 ? `${plural(total.editsWithoutBefore, 'edited budget', 'edited budgets')} with no value before` : null,
    ].filter((part): part is string => part !== null);
    return parts.length > 0 ? [`Budgets of unknown type (no sum): ${parts.join(', ')}`] : [];
  }
  const type = TYPE_WORDS[total.type];
  const lines: string[] = [];
  if (total.creates > 0)
    lines.push(`New ${type}budgets: ${formatMoney(total.added, total.currency)} on ${plural(total.creates, 'new object', 'new objects')}`);
  if (total.raises > 0)
    lines.push(`Raised ${type}budgets: +${formatMoney(total.raised, total.currency)} on ${plural(total.raises, 'budget', 'budgets')}`);
  if (total.cuts > 0)
    lines.push(`Cut ${type}budgets: −${formatMoney(total.cut, total.currency)} on ${plural(total.cuts, 'budget', 'budgets')}`);
  if (total.editsWithoutBefore > 0) {
    lines.push(
      `Edited ${type}budgets, value before unknown: ${plural(total.editsWithoutBefore, 'budget', 'budgets')} set to ${formatMoney(total.newValueWithoutBefore, total.currency)} in all`,
    );
  }
  return lines;
}

function BudgetList({ budgets }: { budgets: BudgetTotal[] }) {
  const units = [...new Set(budgets.map(({ unit }) => unit))].map((unit) => budgets.filter((total) => total.unit === unit));
  return (
    <ul className="space-y-1.5" aria-label="Budget changes">
      {units.map((totals) => (
        <li key={totals[0].unit} className="type-body-14">
          <p className="text-foreground">{budgetHeading(totals[0])}</p>
          <ul className="text-muted-foreground">
            {totals.flatMap(budgetLines).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function SummaryPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <h4 className="type-caption text-muted-foreground">{title}</h4>
      {children}
    </div>
  );
}

/**
 * The top of a batch of staged ad changes: how many campaigns, ad groups and ads it creates, edits, pauses, resumes or
 * deletes, and the budget it adds or changes, per currency. The same counts as a table and per ad account fold behind
 * "Count by type and account".
 */
export function AdChangeSummary({ changes }: { changes: StagedAdChange[] }) {
  const [open, setOpen] = useState(false);
  if (changes.length === 0) return null;
  const summary = summarizeAdChanges(changes);
  const platforms = summary.networks.map(({ platform }) => platform);
  return (
    <section aria-label="Summary of the staged changes" className="space-y-2 rounded-md border border-border p-2">
      <div className="space-y-0.5 px-0.5">
        <h3 className="type-label-14 text-foreground">
          {plural(summary.total, 'change', 'changes')}
          {summary.accounts.length > 1 ? ` in ${summary.accounts.length} ad accounts` : null}
        </h3>
        <p className="type-body-14 text-muted-foreground">{describeCounts({ counts: summary.counts, platforms })}</p>
      </div>
      {summary.budgets.length > 0 ? (
        <div className="px-0.5">
          <BudgetList budgets={summary.budgets} />
        </div>
      ) : null}
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="group/count flex items-center gap-1 rounded-sm px-0.5 type-body-14 text-muted-foreground hover:text-foreground">
          <ChevronDown className="size-3.5 shrink-0 -rotate-90 transition-transform group-data-[state=open]/count:rotate-0" />
          Count by type and account
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3 pt-2">
          <CountTable counts={summary.counts} platforms={platforms} />
          <SummaryPart title="Where">
            <WhereList networks={summary.networks} accounts={summary.accounts} />
          </SummaryPart>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
