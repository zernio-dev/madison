'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Copy, Eye, EyeOff, Globe } from '@/components/ui/icons';
import { ErrorMark, WarningMark } from '@/components/ui/marks';
import { toast } from '@/components/ui/sonner';
import { cn } from '@/libs/utils/cn';

import {
  countedLength,
  displayHost,
  lengthTone,
  liveLines,
  searchAdHeadlines,
  type AdCopyModel,
  type CopyGroup,
  type CopyLine,
  type CopyPlatform,
  type LengthTone,
} from './ad-copy';

/** A group shows this many lines; the rest open with "Show n more". */
const FOLD_AFTER = 5;

function copyText(text: string, what: string) {
  if (!navigator.clipboard) {
    toast.error('Could not copy');
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => toast.success(`Copied ${what}`),
    () => toast.error('Could not copy'),
  );
}

const TONE_TEXT: Record<LengthTone, string> = {
  ok: 'text-muted-foreground',
  over: 'text-foreground font-medium',
  long: 'text-foreground font-medium',
};

function LengthCount({ line, group, platform }: { line: CopyLine; group: CopyGroup; platform: CopyPlatform }) {
  const length = countedLength({ text: line.text, platform });
  if (group.limit === null) return null;
  const tone = line.status === 'removed' ? 'ok' : lengthTone({ length, group });
  const note = tone === 'over' ? `, ${length - group.limit} over the limit` : tone === 'long' ? ', may be cut' : '';
  return (
    <span className={cn('shrink-0 text-xs tabular-nums', TONE_TEXT[tone])} title={`${length} of ${group.limit} characters${note}`}>
      {tone === 'over' ? <ErrorMark /> : null}
      {tone === 'long' ? <WarningMark /> : null}
      {length}/{group.limit}
      {tone === 'over' ? <span className="sr-only"> characters, over the limit</span> : null}
      {tone === 'long' ? <span className="sr-only"> characters, may be cut</span> : null}
    </span>
  );
}

function PinBadge({ line }: { line: CopyLine }) {
  if (line.pinBefore !== undefined) {
    const was = line.pinBefore ? `Pin ${line.pinBefore}` : 'no pin';
    const now = line.pin ? `Pin ${line.pin}` : 'no pin';
    return (
      <span className="shrink-0 rounded-sm bg-neutral-fill px-1 text-xs text-muted-foreground" title="The pin moved">
        {was} → {now}
      </span>
    );
  }
  if (!line.pin) return null;
  return (
    <span className="shrink-0 rounded-sm bg-neutral-fill px-1 text-xs text-muted-foreground" title={`Pinned to position ${line.pin}`}>
      Pin {line.pin}
    </span>
  );
}

const STATUS_ROW: Record<CopyLine['status'], string> = {
  kept: '',
  added: 'bg-success-subtle',
  removed: 'bg-danger-subtle',
};

/** Lines for "Copy all": one per line, or a blank line between them when a line has line breaks of its own. */
export const joinLines = (texts: string[]) => texts.join(texts.some((text) => text.includes('\n')) ? '\n\n' : '\n');

/** A line as a button names it: long primary text is cut, so a screen reader does not read a paragraph per button. */
const shortText = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);

function Line({ line, group, platform }: { line: CopyLine; group: CopyGroup; platform: CopyPlatform }) {
  const removed = line.status === 'removed';
  return (
    <li className={cn('flex min-w-0 items-start gap-2 rounded-sm px-1.5 py-1', STATUS_ROW[line.status])}>
      <span aria-hidden className={cn('w-3 shrink-0 text-center text-xs leading-5', removed ? 'text-danger' : 'text-success')}>
        {line.status === 'added' ? '+' : removed ? '−' : ''}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {line.label ? <span className="text-xs text-muted-foreground">{line.label}</span> : null}
        <PinBadge line={line} />
        {line.status === 'added' ? <span className="sr-only">Added: </span> : null}
        {removed ? <span className="sr-only">Removed: </span> : null}
        <span
          className={cn(
            'min-w-0 whitespace-pre-line break-words text-sm',
            removed ? 'text-muted-foreground line-through' : 'text-foreground',
          )}
        >
          {line.text}
        </span>
        {line.note ? <span className="basis-full text-xs text-muted-foreground">{line.note}</span> : null}
      </span>
      <LengthCount line={line} group={group} platform={platform} />
      {removed ? (
        <span className="size-6 shrink-0" />
      ) : (
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={`Copy "${shortText(line.text)}"`}
          title="Copy"
          onClick={() => copyText(line.text, 'line')}
        >
          <Copy aria-hidden />
        </Button>
      )}
    </li>
  );
}

function Group({ group, platform }: { group: CopyGroup; platform: CopyPlatform }) {
  const [open, setOpen] = useState(false);
  const live = liveLines(group);
  // The fold hides only unchanged lines: what an edit adds, removes or re-pins stays in view.
  let kept = 0;
  const shown = open
    ? group.lines
    : group.lines.filter((line) => line.status !== 'kept' || line.pinBefore !== undefined || kept++ < FOLD_AFTER);
  const hidden = group.lines.length - shown.length;
  const over = live.filter((line) => lengthTone({ length: countedLength({ text: line.text, platform }), group }) === 'over').length;
  return (
    <div role="group" aria-label={group.label} className="space-y-0.5">
      <div className="flex items-center gap-2">
        <h4 className="text-xs font-medium text-foreground">{group.label}</h4>
        <span className="text-xs text-muted-foreground tabular-nums">{live.length}</span>
        {over > 0 ? (
          <span className="text-xs font-medium text-foreground">
            <ErrorMark />
            {over} over the limit
          </span>
        ) : null}
        {live.length > 1 ? (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
            aria-label={`Copy all ${group.label.toLowerCase()}`}
            onClick={() => copyText(joinLines(live.map((line) => line.text)), group.label.toLowerCase())}
          >
            <Copy aria-hidden className="size-3" /> Copy all
          </Button>
        ) : null}
      </div>
      <ul className="space-y-px">
        {shown.map((line, index) => (
          <Line key={`${line.status}:${line.label ?? ''}:${line.text}:${index}`} line={line} group={group} platform={platform} />
        ))}
      </ul>
      {group.beforeUnknown ? <p className="px-1.5 text-xs text-muted-foreground">Before: unknown</p> : null}
      {hidden > 0 || open ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : `Show ${hidden} more`}
        </Button>
      ) : null}
    </div>
  );
}

const groupOf = (model: AdCopyModel, kind: CopyGroup['kind']) => model.groups.find((group) => group.kind === kind);
const liveTexts = (group: CopyGroup | undefined) => (group ? liveLines(group).map((line) => line.text) : []);
const firstLive = (group: CopyGroup | undefined) => liveTexts(group)[0];

const FIGURE = 'overflow-hidden rounded-sm border border-border bg-background';

/** Under a preview of an edit, so nobody reads the empty places as missing copy. */
function PartialNote({ model }: { model: AdCopyModel }) {
  return model.partial ? (
    <figcaption className="border-t border-border px-3 py-1.5 font-sans text-xs text-muted-foreground">
      Only what this change sends. The ad keeps its other values.
    </figcaption>
  ) : null;
}

/** A Google search ad as it shows on a results page: the site and its display path, up to three headlines, two descriptions, then its callouts and sitelinks. */
function SearchAdPreview({ model }: { model: AdCopyModel }) {
  const headlines = searchAdHeadlines(groupOf(model, 'headline'));
  const descriptions = searchAdHeadlines(groupOf(model, 'description'), 2);
  const paths = liveTexts(groupOf(model, 'path')).filter(Boolean);
  const host = displayHost(model.finalUrl);
  const { sitelinks = [], callouts = [] } = model;
  return (
    <figure aria-label="Search ad preview" className={cn(FIGURE, 'font-[Arial,sans-serif]')}>
      <div className="space-y-1 p-3">
        <p className="text-xs font-semibold text-foreground">Sponsored</p>
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Globe className="size-3.5" />
          </span>
          <p className="min-w-0 break-words text-xs text-muted-foreground">{[host ?? 'your site', ...paths].join(' › ')}</p>
        </div>
        <p className="break-words text-base leading-snug text-info">{headlines.length > 0 ? headlines.join(' | ') : 'No headlines'}</p>
        {descriptions.length > 0 ? <p className="break-words text-sm text-muted-foreground">{descriptions.join(' ')}</p> : null}
        {callouts.length > 0 ? <p className="break-words text-sm text-muted-foreground">{callouts.slice(0, 4).join(' · ')}</p> : null}
        {sitelinks.length > 0 ? (
          <ul aria-label="Sitelinks" className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-sm text-info">
            {sitelinks.slice(0, 4).map((sitelink, index) => (
              <li key={`${index}:${sitelink}`}>{sitelink}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <PartialNote model={model} />
    </figure>
  );
}

const MEDIA_BOX = 'flex aspect-[1.91/1] items-center justify-center bg-muted text-xs text-muted-foreground';

/** The ad's own picture, or a box that says what goes there: a video, a picture that does not load, or one the change does not name. */
function FeedMedia({ model }: { model: AdCopyModel }) {
  const [failed, setFailed] = useState(false);
  const { media } = model;
  if (media?.kind === 'image' && !failed) {
    // The picture sits wherever the ad network or the request keeps it, so next/image cannot list its host.
    // eslint-disable-next-line @next/next/no-img-element
    return (
      <img
        src={media.url}
        alt="Picture of the ad"
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="max-h-96 w-full bg-muted object-contain"
      />
    );
  }
  if (model.partial && !media) return null;
  return <div className={MEDIA_BOX}>{failed ? 'The picture did not load' : media?.kind === 'video' ? 'Video' : 'Image or video'}</div>;
}

/** A Meta feed ad: the primary text over the creative, then the headline, the description and the button. */
function FeedAdPreview({ model }: { model: AdCopyModel }) {
  const primary = firstLive(groupOf(model, 'primaryText'));
  const headline = firstLive(groupOf(model, 'metaHeadline'));
  const description = firstLive(groupOf(model, 'metaDescription'));
  const cta = firstLive(groupOf(model, 'cta'));
  const host = displayHost(model.finalUrl);
  return (
    <figure aria-label="Feed ad preview" className={cn(FIGURE, 'max-w-sm')}>
      <div className="space-y-1 p-3">
        <p className="text-xs text-muted-foreground">Sponsored</p>
        {primary ? <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-foreground">{primary}</p> : null}
      </div>
      <FeedMedia model={model} />
      {host || headline || description || cta ? (
        <div className="flex items-center gap-2 bg-muted/50 p-3">
          <div className="min-w-0 flex-1">
            {host ? <p className="truncate text-xs text-muted-foreground">{host}</p> : null}
            {headline ? <p className="truncate text-sm font-semibold text-foreground">{headline}</p> : null}
            {description ? <p className="truncate text-xs text-muted-foreground">{description}</p> : null}
          </div>
          {cta ? <span className="shrink-0 rounded-sm bg-muted px-2.5 py-1 text-xs font-medium text-foreground">{cta}</span> : null}
        </div>
      ) : null}
      <PartialNote model={model} />
    </figure>
  );
}

const canPreview = (model: AdCopyModel) => model.preview !== null && model.groups.some((group) => group.kind !== 'cta');

/** The ad as the network shows it, or nothing when its layout is not one of the two this draws. */
export function AdPreview({ model }: { model: AdCopyModel }) {
  if (!canPreview(model)) return null;
  return model.preview === 'search' ? <SearchAdPreview model={model} /> : <FeedAdPreview model={model} />;
}

/**
 * Ad copy as staff check it: each asset type in the network's order, every line with its length against the network's
 * limit (red when Google would refuse it, amber when Meta would cut it), a copy button per line and per group, an edit's
 * added and removed lines, pins, and a preview of the ad behind a toggle (`preview={false}` for a caller that shows
 * `AdPreview` itself).
 */
export function AdCopy({ model, className, preview = true }: { model: AdCopyModel; className?: string; preview?: boolean }) {
  const [showPreview, setShowPreview] = useState(false);
  return (
    <div className={cn('space-y-3', className)} data-testid="ad-copy">
      {model.groups.map((group) => (
        <Group key={group.kind} group={group} platform={model.platform} />
      ))}
      {preview && canPreview(model) ? (
        <div className="space-y-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
            aria-expanded={showPreview}
            onClick={() => setShowPreview(!showPreview)}
          >
            {showPreview ? <EyeOff aria-hidden className="size-3" /> : <Eye aria-hidden className="size-3" />}{' '}
            {model.preview === 'search' ? 'Preview search ad' : 'Preview feed ad'}
          </Button>
          {showPreview ? <AdPreview model={model} /> : null}
        </div>
      ) : null}
    </div>
  );
}
