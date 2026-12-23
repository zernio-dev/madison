'use client';

import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  FileText,
  History,
  ImageIcon,
  Newspaper,
  Package,
  ScrollText,
  Search,
  Sparkles,
  Zap,
} from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { isRecordKind, type RecordKind } from '@madison/core/madison/chat/record-references';
import { badgeVariants } from '@/components/ui/badge';
import { cn } from '@/libs/utils/cn';
import type { CatalogEntry } from './catalog-tokens';

const RECORD_ICONS: Record<RecordKind, LucideIcon> = {
  alert: Bell,
  brief: Newspaper,
  weekly: Newspaper,
  digest: ScrollText,
  report: BarChart3,
  signal: Activity,
  keyword: Search,
  change: History,
};

export function CatalogIcon({ entry, className }: { entry: Pick<CatalogEntry, 'kind' | 'mediaType'>; className?: string }) {
  if (isRecordKind(entry.kind)) {
    const RecordIcon = RECORD_ICONS[entry.kind];
    return <RecordIcon className={className} aria-hidden />;
  }
  if (entry.kind === 'skill') return <Sparkles className={className} aria-hidden />;
  if (entry.kind === 'tool') return <Zap className={className} aria-hidden />;
  if (entry.kind === 'product') return <Package className={className} aria-hidden />;
  if (entry.kind === 'knowledge') return <BookOpen className={className} aria-hidden />;
  return entry.mediaType?.startsWith('image/') ? (
    <ImageIcon className={className} aria-hidden />
  ) : (
    <FileText className={className} aria-hidden />
  );
}

/**
 * A token as a pill, in the prompt box and in a sent message alike: a command reads as it is typed, a reference by its title.
 * The reference's fill is the colour of the bubble a sent message sits in, so its border is what shows the pill there.
 */
export function CatalogChip({ entry }: { entry: CatalogEntry }) {
  const command = entry.token.startsWith('/');
  return (
    <span
      title={entry.token}
      className={cn(
        badgeVariants({ variant: command ? 'info' : 'neutral' }),
        'mx-px max-w-full gap-1 align-baseline',
        !command && 'border border-border text-foreground',
      )}
    >
      {command ? null : <CatalogIcon entry={entry} className="size-3 shrink-0" />}
      <span className="truncate">{command ? entry.token : entry.title}</span>
    </span>
  );
}
