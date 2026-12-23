'use client';

import { createContext, useContext, useMemo, type ReactNode, type RefObject } from 'react';
import { Copy, Download, FileText, Link, ScrollText } from '@/components/ui/icons';
import type { ReportBlock, ReportEvent } from '@madison/core/madison/chart-spec';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DetailView } from '@/components/ui/detail-view';
import type { DetailViewAction } from '@/components/ui/detail-view-types';
import { RowActionsMenu } from '@/components/ui/list-view-parts';
import { toast } from '@/components/ui/sonner';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { Markdown } from '../Markdown';
import { MadisonChart } from './MadisonChart';
import { copyRichText, reportHtml, reportMarkdown } from './report-export';

/** One report as every view of it reads it: the drawer from the conversation's events, the permalink from the table. */
export interface ReportView {
  id: string;
  title: string;
  summary?: string;
  blocks: ReportBlock[];
  revision: number;
}

export const reportViewOf = ({ reportId, ...report }: ReportEvent): ReportView => ({ id: reportId, ...report });

const reportPath = (id: string) => `/reports/${id}`;

const revisionLabel = (revision: number) => `Revision ${revision}`;

function ChartBlock({ chart }: { chart: Extract<ReportBlock, { type: 'chart' }>['chart'] }) {
  const input = useMemo(() => ({ ...chart }), [chart]);
  return <MadisonChart input={input} />;
}

/** The report's blocks in Madison's order; each block is one `[data-report-block]` child, which the rich-text copy reads. */
export function ReportBody({ report, bodyRef }: { report: ReportView; bodyRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={bodyRef} className="space-y-4">
      {report.blocks.map((block, index) => (
        <div key={index} data-report-block={block.type} className="break-inside-avoid">
          {block.type === 'markdown' ? <Markdown>{block.text}</Markdown> : <ChartBlock chart={block.chart} />}
        </div>
      ))}
    </div>
  );
}

function copied(what: string): void {
  toast.success(`${what} copied`);
}
function notCopied(): void {
  toast.error('Could not copy the report');
}

/** Copy link and Copy stay in view as icons; markdown and the PDF fold into "More actions". */
export function reportActions({
  report,
  bodyRef,
  onPdf,
}: {
  report: ReportView;
  bodyRef: RefObject<HTMLDivElement | null>;
  onPdf: () => void;
}): { icons: DetailViewAction[]; more: DetailViewAction[] } {
  const markdown = () => reportMarkdown(report);
  return {
    icons: [
      {
        label: 'Copy link',
        icon: Link,
        onClick: () =>
          navigator.clipboard.writeText(`${window.location.origin}${reportPath(report.id)}`).then(() => copied('Link'), notCopied),
      },
      {
        label: 'Copy',
        icon: Copy,
        onClick: () => {
          const node = bodyRef.current;
          const html = node ? reportHtml({ report, node }) : Promise.reject(new Error('Report not rendered'));
          return copyRichText({ html, text: markdown() }).then(() => copied('Report'), notCopied);
        },
      },
    ],
    more: [
      {
        label: 'Copy as markdown',
        icon: FileText,
        onClick: () => navigator.clipboard.writeText(markdown()).then(() => copied('Markdown'), notCopied),
      },
      { label: 'Download PDF', icon: Download, onClick: onPdf },
    ],
  };
}

/** The same actions outside a drawer, for the permalink page's bar. */
export function ReportActionBar({ icons, more }: ReturnType<typeof reportActions>) {
  return (
    <>
      {icons.map((action) => (
        <Tooltip key={action.label} content={action.label}>
          <Button variant="ghost" size="icon-sm" aria-label={action.label} onClick={() => void action.onClick?.()}>
            {action.icon ? <action.icon /> : null}
          </Button>
        </Tooltip>
      ))}
      <RowActionsMenu label="More actions" actions={more.map(({ label, icon, onClick }) => ({ label, icon, onClick }))} />
    </>
  );
}

/** What the thread shows for a `publish_report` call: the report at a glance, opening it in the drawer. */
export function ReportArtifactCard({
  title,
  summary,
  revision,
  publishing,
  onOpen,
}: {
  title: string;
  summary?: string;
  revision: number | null;
  publishing: boolean;
  onOpen: (() => void) | null;
}) {
  const body = (
    <>
      <span className="flex items-center gap-2 border-b border-border bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
        <ScrollText className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium">Report</span>
        {publishing ? (
          <span role="status" aria-label="Publishing">
            <Spinner />
          </span>
        ) : null}
        {revision !== null ? <span>{revisionLabel(revision)}</span> : null}
      </span>
      <span className="block space-y-0.5 px-3 py-2">
        <span className="block truncate type-label-14 text-foreground">{title}</span>
        {summary ? <span className="block truncate type-body-14 text-muted-foreground">{summary}</span> : null}
      </span>
    </>
  );
  const frame = 'not-prose block w-full overflow-hidden rounded-md border border-border bg-card text-left';
  if (!onOpen) return <div className={frame}>{body}</div>;
  return (
    <Button
      variant="ghost"
      onClick={onOpen}
      aria-label={`Open report ${title}`}
      className={`${frame} h-auto whitespace-normal p-0 font-normal hover:bg-accent look-v2:p-0`}
    >
      {body}
    </Button>
  );
}

interface ReportsContextValue {
  reports: Record<string, ReportEvent>;
  open: (reportId: string) => void;
}

const ReportsContext = createContext<ReportsContextValue | null>(null);

export function ReportsProvider({ value, children }: { value: ReportsContextValue; children: ReactNode }) {
  return <ReportsContext.Provider value={value}>{children}</ReportsContext.Provider>;
}

/** Null outside a conversation, where a card has nothing to open. */
export const useReports = () => useContext(ReportsContext);

/** A report opened from the thread or the Reports tab; its PDF opens the permalink, which prints itself. */
export function ReportDrawer({
  report,
  bodyRef,
  onClose,
}: {
  report: ReportView | null;
  bodyRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  return (
    <DetailView
      open={report !== null}
      onClose={onClose}
      item={report}
      size="lg"
      describe={(shown) => {
        const { icons, more } = reportActions({
          report: shown,
          bodyRef,
          onPdf: () => window.open(`${reportPath(shown.id)}?print=1`, '_blank', 'noopener'),
        });
        return {
          media: { icon: ScrollText },
          title: shown.title,
          subtitle: shown.summary,
          chips: <Badge variant="outline">{revisionLabel(shown.revision)}</Badge>,
          actions: icons,
          more,
          sections: [{ id: 'report', content: <ReportBody report={shown} bodyRef={bodyRef} /> }],
        };
      }}
    />
  );
}
