'use client';

import { useState } from 'react';
import { ChevronDown, MessageSquare, Trash2 } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Spinner } from '@/components/ui/spinner';
import { StatusPill, type PillVariant } from '@/components/ui/status-pill';
import { cn } from '@/libs/design-system';
import { AdCopy, AdPreview } from '@/components/ads/copy/AdCopy';
import {
  adCopyFromDiff,
  copyChangeSummary,
  creativesFromDiff,
  holdsAdCopy,
  type AdCopyModel,
  type CreativeCopy,
} from '@/components/ads/copy/ad-copy';
import {
  changeFields,
  fieldSummary,
  isMoneyField,
  type ChangeField,
  type ChangeFields,
  type FieldContext,
} from '@/components/ads/changes/change-fields';
import { ChangeFieldList, FieldValue } from '@/components/ads/changes/ChangeFieldList';
import { changeTitle } from '@/components/ads/changes/change-labels';
import type { AdChangeDiffEntry, AdChangeType } from '@/components/ads/changes/types';
import { WarningText } from '@/components/ui/marks';
import { actionOfChange, isKeywordWrite, keywordWriteOf, type ChangeAction } from './ad-change-summary';
import { createPreviewOf, isStatus, type CreatePreview } from './create-preview';
import { sharedScopeWarnings } from './shared-scope';
import { startStatusOf } from './start-status';
import type { StagedAdChange } from './ad-change-tree';
import { alsoInText, changeNotes, strategyNote, askText, chipOf, isDecidable, type Chip, type RowState } from './staged-change-view';

export interface ChangeActions {
  states: Map<string, RowState> | null;
  /** Null while nothing can be decided, so the row hides its discard and its box. */
  onDiscard: ((change: StagedAdChange) => void) | null;
  /** A change starts with its values in view; in a long batch it starts as a few lines. */
  startOpen: boolean;
  /** The changes a batch confirm or discard takes. */
  selected: ReadonlySet<string>;
  /** Null while nothing can be decided. */
  onSelect: ((change: StagedAdChange, on: boolean) => void) | null;
  /** Puts a request about the change in the composer; null where there is no chat to write in (the demo). */
  onAsk: ((text: string) => void) | null;
  /** The time the chips are read at: a change past its `expiresAt` is expired. */
  now: number;
}

/** A folded change shows this many of its values. */
const SUMMARY_LINES = 3;

/** The keyword writes in the words staff use; what `updateAdKeyword` does is read from its status. */
const KEYWORD_TITLES: Record<string, string> = {
  addAdKeywords: 'Add keywords',
  updateAdKeyword: 'Update keyword',
  removeAdKeyword: 'Remove keyword',
  editCampaignNegativeKeywords: 'Edit negative keywords',
  replaceCampaignNegativeKeywords: 'Replace negative keywords',
  createAdNegativeKeywordList: 'Create negative keyword list',
  editAdNegativeKeywordListKeywords: 'Edit negative keyword list',
  replaceAdNegativeKeywordListKeywords: 'Replace negative keyword list',
};

function keywordTitle(change: StagedAdChange): string | null {
  const operation = change.request?.operation;
  if (!operation || !Object.hasOwn(KEYWORD_TITLES, operation)) return null;
  const action = actionOfChange(change);
  if (operation === 'updateAdKeyword' && action !== 'edit' && action !== 'create') return `${ACTION_PILLS[action].label} keyword`;
  if (operation === 'addAdKeywords' && keywordWriteOf(change) === 'negative_keyword') return 'Add negative keywords';
  return KEYWORD_TITLES[operation];
}

// Any other write staged as its request is named by its operation ("Create ad label").
export const titleOf = (change: StagedAdChange) =>
  keywordTitle(change) ??
  changeTitle({
    change: { type: change.type as AdChangeType, platform: change.platform, request: change.request ?? undefined },
    diff: change.diff,
  });

const ACTION_PILLS: Record<Exclude<ChangeAction, 'edit'>, { label: string; variant: PillVariant }> = {
  create: { label: 'Create', variant: 'info' },
  pause: { label: 'Pause', variant: 'info' },
  resume: { label: 'Resume', variant: 'info' },
  delete: { label: 'Delete', variant: 'danger' },
};

/** What the change does, in one word coloured by what it does to delivery; the same action the summary counts and the tag shows. */
function actionOf(change: StagedAdChange): { label: string; variant: PillVariant } {
  const action = actionOfChange(change);
  // A write at no level keeps its own name ("Remove keyword"), in the colour of what it does.
  if ((change.level ?? 'other') === 'other') {
    if (action === 'edit') return { label: titleOf(change), variant: 'info' };
    // A keyword write, a create, or a delete sent as DELETE names itself ("Remove keyword"); any other update that
    // pauses, resumes or removes (by its status) says so first.
    const namesItself = isKeywordWrite(change) || action === 'create' || change.request?.method.toUpperCase() === 'DELETE';
    const said = namesItself ? titleOf(change) : `${ACTION_PILLS[action].label} · ${titleOf(change)}`;
    return { label: said, variant: ACTION_PILLS[action].variant };
  }
  if (action !== 'edit') return ACTION_PILLS[action];
  return { label: change.type === 'campaign_targeting' ? 'Update targeting' : 'Update', variant: 'info' };
}

/** Whether the tree shows this object by name over the change; its id is then in the tooltip of its kind. */
const isNamedAbove = ({ change, id }: { change: StagedAdChange; id: string }) =>
  // A write at no level whose campaign is not known stands apart, with no object over it.
  ((change.level ?? 'other') !== 'other' || change.campaign !== null) &&
  [change.campaign, change.adGroup, change.ad].some((parent) => parent?.id === id && parent.name !== null);

/** What a write at no level acts on, when the tree above it does not name that: the keyword, the audience, the list. */
function subjectOf(change: StagedAdChange): ChangeField | null {
  const { targetName } = change;
  const copies = /Copy$|^duplicate/.test(change.request?.operation ?? '');
  if ((change.level ?? 'other') !== 'other' || (change.creates && !copies) || !targetName) return null;
  if ([change.campaign, change.adGroup, change.ad].some((parent) => parent?.name === targetName)) return null;
  const base = { kind: 'value', key: 'target', before: null, after: targetName, beforeUnknown: false } as const;
  const oneKeyword = change.request?.operation === 'updateAdKeyword' || change.request?.operation === 'removeAdKeyword';
  return oneKeyword
    ? { ...base, label: 'Keyword', note: 'Zernio does not give its match type or ad group' }
    : { ...base, label: isKeywordWrite(change) ? 'List' : copies ? 'Copy of' : 'On' };
}

/** The entries worth a row: a new object's name is its heading, and a delete is all in its pill. */
function shownEntries(change: StagedAdChange): AdChangeDiffEntry[] {
  const deletes = actionOfChange(change) === 'delete';
  return change.diff.filter((entry) => {
    if (entry.field === 'name')
      return !(
        change.creates &&
        (change.level ?? 'other') !== 'other' &&
        typeof entry.after === 'string' &&
        entry.after.trim() === change.targetName
      );
    if (entry.field === 'status') return !(deletes && !entry.beforeAvailable);
    return true;
  });
}

interface ReadChange extends ChangeFields {
  /** What the change does past the object it shows on, and the other chats that change its campaign too. */
  shared: string[];
  copy: AdCopyModel | null;
  creatives: (Omit<CreativeCopy, 'rest'> & ChangeFields)[];
}

/** A change as it reads: its ad copy, the ads it makes when it makes several, and every other value. */
function readChange(change: StagedAdChange): ReadChange {
  const context: FieldContext = {
    platform: change.platform,
    currency: change.adAccountCurrency ?? null,
    creates: change.creates,
    budgetType: change.targetBudgetType ?? null,
    operation: change.request?.operation ?? null,
    keywordWrite: keywordWriteOf(change),
    path: change.request?.path ?? null,
  };
  const holdsCopy = holdsAdCopy(change);
  const copy = holdsCopy
    ? adCopyFromDiff({ diff: change.diff, platform: change.platform, creates: change.creates, editsAd: change.type === 'ad_update' })
    : null;
  const creatives = holdsCopy ? creativesFromDiff({ diff: change.diff, platform: change.platform }) : [];
  const rest = shownEntries(change).filter(
    (entry) =>
      !copy?.fields.has(entry.field) &&
      !(creatives.length > 0 && entry.field === 'creatives') &&
      !(entry.field === 'strategy in use' && strategyNote(change) !== null),
  );
  const { fields, ids } = changeFields({ diff: rest, context });
  const subject = subjectOf(change);
  const start = startStatusOf(change);
  // After the first value, so that a folded change shows it too.
  const own = start ? [...fields.slice(0, 1), start, ...fields.slice(1)] : fields;
  return {
    shared: [...changeNotes(change), ...(change.unread ? [] : sharedScopeWarnings(change))],
    copy: copy?.model ?? null,
    creatives: creatives.map(({ rest: own, ...creative }) => ({
      ...creative,
      ...changeFields({ diff: own, context: { ...context, creates: true } }),
    })),
    fields: subject ? [subject, ...own] : own,
    ids: ids.filter(({ value }) => !isNamedAbove({ change, id: value })),
  };
}

/** Why a change has no values to show. Null for one that says it all with its name: a delete, a pause. */
function emptyText(change: StagedAdChange): string | null {
  if (change.diff.length > 0 || change.creates || actionOfChange(change) === 'delete') return null;
  return change.type === 'operation' ? 'This change sends no values.' : 'The object already holds every value of this change.';
}

/** The ad as it will show, then its copy line by line with the characters each line takes. */
function Copy({ model }: { model: AdCopyModel }) {
  return (
    <div className="space-y-3">
      <AdPreview model={model} />
      <AdCopy model={model} preview={false} />
    </div>
  );
}

function Ids({ ids }: Pick<ChangeFields, 'ids'>) {
  if (ids.length === 0) return null;
  return <p className="break-words type-caption text-muted-foreground">{ids.map(({ label, value }) => `${label} ${value}`).join(' · ')}</p>;
}

/** A new campaign, ad set or ad: its name and kind, then what staff check first. Every other value folds below. */
function PreviewCard({ preview, copy }: { preview: CreatePreview; copy: AdCopyModel | null }) {
  const [all, setAll] = useState(false);
  return (
    <section
      aria-label={`New ${preview.word.toLowerCase()} ${preview.name}`}
      className="space-y-2 rounded-md border border-border bg-background p-2"
    >
      <div className="min-w-0">
        <p className="break-words type-caption text-muted-foreground">
          New {preview.word.toLowerCase()}
          {preview.where ? ` · ${preview.where}` : ''}
        </p>
        <p className="break-words type-label-14 text-foreground">{preview.name}</p>
      </div>
      {preview.rows.length > 0 ? (
        <dl className="space-y-1 type-body-14">
          {preview.rows.map((row) => (
            <div key={row.label} className="grid min-w-0 gap-x-3 @xs:grid-cols-[6rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 break-words text-foreground">
                {typeof row.value === 'string' ? row.value : <FieldValue field={row.value} />}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {copy ? <Copy model={copy} /> : null}
      {preview.rest.length > 0 ? (
        <Collapsible open={all} onOpenChange={setAll}>
          <CollapsibleTrigger className="group/all flex items-center gap-1 rounded-sm type-body-14 text-muted-foreground hover:text-foreground">
            <ChevronDown className="size-3.5 shrink-0 -rotate-90 transition-transform group-data-[state=open]/all:rotate-0" />
            {all ? 'Hide other values' : `${preview.rest.length} other ${preview.rest.length === 1 ? 'value' : 'values'}`}
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1.5">
            <ChangeFieldList fields={preview.rest} label="Other values" />
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </section>
  );
}

function ChangeBody({ change, read, onAsk }: { change: StagedAdChange; read: ReadChange; onAsk: (() => void) | null }) {
  if (change.unread) {
    const said = change.diff[0]?.after;
    return (
      <Callout tone="warning" title="Zernio did not give the values of this change">
        {typeof said === 'string' ? said : 'Reload before you publish.'}
        {change.alsoIn?.length ? <p>{alsoInText(change)}</p> : null}
      </Callout>
    );
  }
  const empty = emptyText(change);
  const preview = createPreviewOf({ change, fields: read.fields });
  return (
    <div className="space-y-3">
      {read.shared.length > 0 ? (
        <div className="break-words type-body-14 text-foreground">
          {read.shared.map((warning) => (
            <WarningText key={warning}>{warning}</WarningText>
          ))}
        </div>
      ) : null}
      {empty ? <p className="type-body-14 text-muted-foreground">{empty}</p> : null}
      {read.copy && !preview ? <Copy model={read.copy} /> : null}
      {read.creatives.length > 0 ? (
        <ol aria-label="Ads this change makes" className="space-y-4">
          {read.creatives.map((creative, index) => (
            <li key={`${index}:${creative.name}`} className="space-y-2">
              <h4 className="break-words type-label-14 text-foreground">{creative.name}</h4>
              {creative.model ? <Copy model={creative.model} /> : null}
              <ChangeFieldList fields={creative.fields} label={`Values of ${creative.name}`} />
              <Ids ids={creative.ids} />
            </li>
          ))}
        </ol>
      ) : null}
      {preview ? (
        <PreviewCard preview={preview} copy={read.copy} />
      ) : (
        <ChangeFieldList fields={read.fields} label={change.creates ? 'Values' : 'Changed values'} />
      )}
      <Ids ids={read.ids} />
      {onAsk ? (
        <Button variant="outline" size="sm" onClick={onAsk}>
          <MessageSquare />
          Ask Madison to change this
        </Button>
      ) : null}
    </div>
  );
}

/** The heading of a failed change: what this panel tried, or that Zernio itself says the change failed. */
const failedTitle = (state: RowState | undefined) =>
  state?.kind === 'failed' ? (state.decision === 'reject' ? 'Not discarded' : 'Problem') : 'Failed in Zernio';

/** Where the change stands: staged, then confirming and confirmed (or failed) once someone decides it. */
function StateChip({ chip }: { chip: Chip }) {
  const busy = chip.kind === 'confirming' || chip.kind === 'discarding';
  return (
    <span className="inline-flex shrink-0 items-center gap-1" role="status">
      {busy ? <Spinner className="size-3" /> : null}
      <StatusPill label={chip.label} variant={chip.variant} size="sm" />
    </span>
  );
}

/** One value on one line. It says an unknown old value as plainly as the open change does. */
const lineOf = (field: ChangeField) =>
  field.kind === 'value' && field.before === null && field.beforeUnknown
    ? `${field.label}: before unknown → ${field.after}`
    : fieldSummary(field);

/** A folded change: its first values, one line each, and how many more it has. */
function FoldedLines({ read, unread }: { read: ReadChange; unread: boolean }) {
  const lines = unread
    ? ['Zernio did not give its values']
    : [...(read.copy?.groups.map(copyChangeSummary) ?? []), ...read.creatives.map(({ name }) => name), ...read.fields.map(lineOf)];
  if (lines.length === 0) return null;
  const hidden = lines.length - SUMMARY_LINES;
  return (
    <ul className="type-body-14 text-muted-foreground">
      {lines.slice(0, SUMMARY_LINES).map((line, index) => (
        <li key={`${index}:${line}`} className="truncate">
          {line}
        </li>
      ))}
      {hidden > 0 ? (
        <li>
          and {hidden} other {hidden === 1 ? 'value' : 'values'}
        </li>
      ) : null}
    </ul>
  );
}

/** A fold never takes a warning away. Apart from the button of the row: its name would hide them from a screen reader. */
function FoldedWarnings({ read, indent }: { read: ReadChange; indent: boolean }) {
  const warnings = [...read.shared, ...read.fields.flatMap((field) => ('warning' in field && field.warning ? [field.warning] : []))];
  if (warnings.length === 0) return null;
  return (
    <ul aria-label="Warnings" className={cn('break-words pb-1 pr-1 type-body-14 text-foreground', indent ? 'pl-12' : 'pl-6')}>
      {warnings.map((warning) => (
        <li key={warning}>
          <WarningText>{warning}</WarningText>
        </li>
      ))}
    </ul>
  );
}

/**
 * A change on its object: a box to take it in a batch, what it does and where it stands, then every value with its old
 * and new one (ad copy as the ad, a new object as a card). Its row folds it to a few lines. A failed change says why,
 * folded or not.
 */
export function ChangeLine({
  change,
  states,
  onDiscard,
  startOpen,
  selected,
  onSelect,
  onAsk,
  now,
}: ChangeActions & { change: StagedAdChange }) {
  const [open, setOpen] = useState(startOpen);
  const action = actionOf(change);
  const title = titleOf(change);
  const read = readChange(change);
  const chip = chipOf({ change, state: states?.get(change.id), now });
  const decidable = isDecidable({ change, now }) && chip.kind !== 'confirmed' && chip.kind !== 'discarded';
  const canSelect = onSelect !== null && decidable;
  return (
    <li className="@container">
      <Collapsible open={open} onOpenChange={setOpen} className="group">
        <div className="flex min-w-0 items-start gap-1">
          {onSelect ? (
            <span className="flex h-7 w-5 shrink-0 items-center justify-center">
              {canSelect ? (
                <Checkbox
                  checked={selected.has(change.id)}
                  onCheckedChange={(on) => onSelect(change, on === true)}
                  aria-label={`Select ${title}`}
                />
              ) : null}
            </span>
          ) : null}
          <CollapsibleTrigger
            className="flex min-w-0 flex-1 items-start gap-1.5 rounded-sm px-1 py-1 text-left hover:bg-accent"
            aria-label={title}
          >
            <ChevronDown className="mt-1 size-3.5 shrink-0 -rotate-90 text-muted-foreground transition-transform group-data-[state=open]:rotate-0" />
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="flex min-w-0 flex-wrap items-center gap-1">
                <StatusPill
                  label={action.label}
                  variant={action.variant}
                  suffix={action.variant === 'danger' ? <Trash2 aria-hidden /> : undefined}
                  title={title}
                  className="max-w-full look-v2:max-w-full"
                />
                <StateChip chip={chip} />
              </span>
              {open ? null : <FoldedLines read={read} unread={change.unread === true} />}
            </span>
          </CollapsibleTrigger>
          <span className="flex h-7 shrink-0 items-center">
            {onDiscard && decidable ? (
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => onDiscard(change)}
                aria-label={`Discard ${title}`}
                title="Discard this change"
              >
                <Trash2 />
              </Button>
            ) : null}
          </span>
        </div>
        {chip.error ? (
          <div className={cn('pb-1 pr-1', onSelect ? 'pl-12' : 'pl-6')}>
            <Callout tone="danger" title={failedTitle(states?.get(change.id))}>
              {chip.error}
            </Callout>
          </div>
        ) : null}
        {open ? null : <FoldedWarnings read={read} indent={onSelect !== null} />}
        <CollapsibleContent className={cn('pb-2 pr-1', onSelect ? 'pl-12' : 'pl-6')}>
          <ChangeBody change={change} read={read} onAsk={onAsk ? () => onAsk(askText({ change, title })) : null} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** The id of what a change acts on, when Zernio gives it no name; null when it has one, and for something new. */
export function idOfUnnamed(change: StagedAdChange): string | null {
  const own = { campaign: change.campaign, ad_group: change.adGroup, ad: change.ad, other: null }[change.level ?? 'other'];
  if (change.creates || change.targetName || own?.name) return null;
  const id = change.targetId ?? own?.id;
  if (id) return `ID ${id}`;
  // A write that names no object of its own says where it goes with the name over it.
  if (actionOfChange(change) !== 'delete' && (change.ad?.name ?? change.adGroup?.name ?? change.campaign?.name)) return null;
  return (
    readChange(change)
      .ids.map(({ label, value }) => `${label} ${value}`)
      .join(' · ') || null
  );
}

/** By the case of its letters, so that `jobId` is no bid. */
const SPEND = /[Bb]udget|[Bb]id|[Ss]pen[dt]|[Cc]pc|[Cc]pa|[Rr]oas|(?:^|\.)(?:endDate|endTime|timeEnd)$/;
/** What can start or raise spend: the last step before the write always shows it. */
const isAlwaysShown = ({ key }: ChangeField) => isStatus(key) || isMoneyField(key) || SPEND.test(key);

/** True for a change with a value that can start or raise spend, or that makes something that starts by itself: a long list never leaves it out. */
export const canMoveSpend = (change: StagedAdChange): boolean => readChange(change).fields.some(isAlwaysShown);

/** What a change does past the object it names, and the other chats that change its campaign too: the card and the confirm dialog say it. */
export const warningsOf = (change: StagedAdChange): string[] => readChange(change).shared;

/** One change for the list in the confirm dialog: what it does, its first value, each one that can start or raise spend, and how many more values it has. */
export function changeSummaryLine(change: StagedAdChange): string {
  const { fields, copy, creatives } = readChange(change);
  const shown = fields.filter((field, at) => at === 0 || isAlwaysShown(field)).map(lineOf);
  const more = fields.length - shown.length + (copy?.groups.length ?? 0) + creatives.length;
  const rest = more > 0 ? `${more} other ${more === 1 ? 'value' : 'values'}` : null;
  if (shown.length === 0) return rest ? `${titleOf(change)}: ${rest}` : titleOf(change);
  return `${titleOf(change)}: ${shown.join('; ')}${rest ? `, and ${rest}` : ''}`;
}
