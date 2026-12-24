'use client';

import { useState, type ReactNode } from 'react';
import { ArrowRight } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/libs/design-system';
import { keywordSyntax, NOT_SET, type ChangeField, type ItemStatus, type KeywordsField, type ListField, type ValueField } from '@/components/ads/changes/change-fields';
import { WarningText } from '@/components/ui/marks';

/** A change shows this many of its values, and a list this many of its entries; the rest open with "Show n more". */
const FIELDS_SHOWN = 10;
const ITEMS_SHOWN = 8;
const KEYWORDS_SHOWN = 16;

/** The first entries, and a button that says how many more there are: nothing is hidden without its count. */
function useFold<Item>({ items, limit, noun }: { items: Item[]; limit: number; noun: string }): { shown: Item[]; toggle: ReactNode } {
  const [open, setOpen] = useState(false);
  // A fold that hides one entry takes the place of that entry.
  if (items.length <= limit + 1) return { shown: items, toggle: null };
  return {
    shown: open ? items : items.slice(0, limit),
    toggle: (
      <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Show less' : `Show ${items.length - limit} more ${noun}`}
      </Button>
    ),
  };
}

/** Said plainly where an edit's old value could not be read: never a guess. */
const UNKNOWN_BEFORE = 'Before: unknown';

const isLink = (text: string) => /^https?:\/\/\S+$/.test(text);

/** A link stands on its own line and opens the page, so staff can check where the ad sends people. */
function Text({ text }: { text: string }) {
  if (!isLink(text)) return <>{text}</>;
  return <a href={text} target="_blank" rel="noopener noreferrer" className="break-all underline decoration-border underline-offset-2 hover:decoration-foreground">{text}</a>;
}

/** A value too long to stand beside its name: a link. */
const isWide = (field: ChangeField) => (field.kind === 'value' ? [field.before, field.after] : field.kind === 'list' ? field.items.map(({ text }) => text) : []).some((text) => text !== null && isLink(text));

/** The old value struck, then the new one in bold, and how far an amount moves. */
function Value({ field }: { field: ValueField }) {
  return (
    <div className="min-w-0 type-body-14">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 whitespace-pre-line">
        {field.before === null && field.beforeUnknown ? (
          <>
            <span className="shrink-0 text-muted-foreground">{UNKNOWN_BEFORE}</span>
            <ArrowRight aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
          </>
        ) : null}
        {field.before !== null ? (
          <>
            {field.before === NOT_SET
              ? <span className="text-muted-foreground">{field.before}</span>
              : <s className="min-w-0 break-words text-muted-foreground"><span className="sr-only">Before: </span><Text text={field.before} /></s>}
            <ArrowRight aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
          </>
        ) : null}
        <strong className="min-w-0 break-words font-semibold text-foreground">{field.before !== null || field.beforeUnknown ? <span className="sr-only">After: </span> : null}<Text text={field.after} /></strong>
        {field.move ? <span className="shrink-0 tabular-nums text-muted-foreground">{field.move}</span> : null}
      </p>
      {field.note ? <p className="type-caption text-muted-foreground">{field.note}</p> : null}
    </div>
  );
}

/** What publishing takes away that the change itself does not show. */
const Warning = ({ text }: { text: string | undefined }) => (text ? <WarningText className="type-caption">{text}</WarningText> : null);

const SIGN: Record<ItemStatus, string> = { added: '+', removed: '−', kept: '' };
const SPOKEN: Record<ItemStatus, string> = { added: 'Added: ', removed: 'Removed: ', kept: '' };
const ITEM_TONE: Record<ItemStatus, string> = { added: 'text-foreground', removed: 'text-muted-foreground line-through', kept: 'text-foreground' };

/** What an edit adds and removes comes first; what it leaves as it was comes last, where a fold can take it. */
const changedFirst = <Item extends { status: ItemStatus }>(items: Item[]) => [...items.filter(({ status }) => status !== 'kept'), ...items.filter(({ status }) => status === 'kept')];

function List({ field }: { field: ListField }) {
  const { shown, toggle } = useFold({ items: changedFirst(field.items), limit: ITEMS_SHOWN, noun: 'entries' });
  const edits = field.items.some(({ status }) => status !== 'kept');
  return (
    <div className="min-w-0 space-y-0.5">
      {field.items.length === 0 ? <p className="type-body-14 font-semibold text-foreground">None</p> : null}
      <ul aria-label={field.label} className="type-body-14" hidden={field.items.length === 0}>
        {shown.map((item, index) => (
          <li key={`${index}:${item.text}`} className="flex min-w-0 gap-1.5">
            {edits ? <span aria-hidden className={cn('w-3 shrink-0 text-center', item.status === 'removed' ? 'text-danger' : 'text-success')}>{SIGN[item.status]}</span> : null}
            <span className="min-w-0 flex-1">
              <span className="sr-only">{SPOKEN[item.status]}</span>
              <span className={cn('break-words', ITEM_TONE[item.status])}><Text text={item.text} /></span>
              {edits && item.status === 'kept' ? <span className="type-caption text-muted-foreground"> no change</span> : null}
              {item.detail ? <span className="block break-words type-caption text-muted-foreground">{item.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {toggle}
      {field.beforeUnknown ? <p className="type-caption text-muted-foreground">{UNKNOWN_BEFORE}</p> : null}
      <Warning text={field.warning} />
    </div>
  );
}

const CHIP_TONE: Record<ItemStatus, string> = {
  added: 'bg-success-subtle text-success',
  removed: 'bg-danger-subtle text-danger line-through',
  kept: 'bg-muted text-foreground',
};

/** Keywords as Google writes them: [exact], "phrase", broad; a negative one behind a minus sign. */
function Keywords({ field }: { field: KeywordsField }) {
  const { shown, toggle } = useFold({ items: changedFirst(field.items), limit: KEYWORDS_SHOWN, noun: 'keywords' });
  return (
    <div className="min-w-0 space-y-0.5">
      {field.items.length === 0 ? <p className="type-body-14 font-semibold text-foreground">None</p> : null}
      <ul aria-label={field.label} className={cn('min-w-0 flex-wrap gap-1 py-0.5', field.items.length === 0 ? 'hidden' : 'flex')}>
        {shown.map((item, index) => (
          <li key={`${index}:${keywordSyntax(item)}`} title={`${field.negative ? 'Negative, ' : ''}${item.match} match`} className={cn('min-w-0 break-words rounded-sm px-1.5 type-body-14', CHIP_TONE[item.status])}>
            <span className="sr-only">{SPOKEN[item.status]}</span>
            {field.negative ? '−' : ''}{keywordSyntax(item)}
            <span className="sr-only">, {item.match} match</span>
          </li>
        ))}
      </ul>
      {toggle}
      <Warning text={field.warning} />
    </div>
  );
}

const hasWarning = (field: ChangeField) => 'warning' in field && Boolean(field.warning);

/** One value of a change, whole: a long list opens with "Show n more". */
export function FieldValue({ field }: { field: ChangeField }) {
  if (field.kind === 'value') return <Value field={field} />;
  if (field.kind === 'list') return <List field={field} />;
  return <Keywords field={field} />;
}

/**
 * The values of a change, each with its name: beside the value where the panel is wide enough, above it in a narrow
 * one. The container is the caller's (`@container`), since the sidebar's width is not the screen's.
 */
export function ChangeFieldList({ fields, label = 'Changed values' }: { fields: ChangeField[]; label?: string }) {
  // First the values with a warning: the fold never hides one.
  const ordered = [...fields.filter(hasWarning), ...fields.filter((field) => !hasWarning(field))];
  const { shown, toggle } = useFold({ items: ordered, limit: FIELDS_SHOWN, noun: 'values' });
  if (fields.length === 0) return null;
  return (
    <div className="min-w-0">
      <dl aria-label={label} className="space-y-1.5">
        {shown.map((field) => (
          <div key={field.key} className={cn('grid min-w-0 gap-x-3', !isWide(field) && '@xs:grid-cols-[7.5rem_minmax(0,1fr)]')}>
            <dt className="break-words type-body-14 text-muted-foreground">{field.label}</dt>
            <dd className="min-w-0"><FieldValue field={field} /></dd>
          </div>
        ))}
      </dl>
      {toggle}
    </div>
  );
}
