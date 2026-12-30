'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { ChevronLeft } from '@/components/ui/icons';
import type { ChatReport } from '@madison/core/madison';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/section';
import { ReportActionBar, ReportBody, reportActions, type ReportView } from '../../chat/ReportArtifact';

/** The PDF is the browser's own "Save as PDF": only the report prints, its charts stay vector SVG and no block splits across pages.
 *  A horizontal bar chart shrinks to the paper, so its long bars are not cut. */
const PRINT_CSS = `@media print {
  @page { margin: 16mm; }
  body * { visibility: hidden; }
  :has([data-report-print]) { overflow: visible !important; height: auto !important; max-height: none !important; position: static !important; }
  [data-report-print], [data-report-print] * { visibility: visible; }
  [data-report-print] { position: absolute; inset: 0 auto auto 0; width: 100%; border: 0; }
  [data-report-print] [data-slot="section-bar"], [data-export="skip"] { display: none; }
  [data-report-block] { break-inside: avoid; }
  [data-horizontal] div { position: static !important; width: auto !important; height: auto !important; overflow: visible !important; }
  [data-horizontal] svg { display: block; width: 100% !important; height: auto !important; max-height: 215mm !important; }
  [data-horizontal] .recharts-tooltip-wrapper { display: none; }
  @media (orientation: landscape) { [data-horizontal] svg { max-height: 135mm !important; } }
}`;

/** Recharts measures its container after mount, so the print waits for the charts to be drawn. */
const PRINT_DELAY_MS = 800;

export function ReportPage({ report, print }: { report: ChatReport; print: boolean }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const view: ReportView = {
    id: report.id,
    title: report.title,
    summary: report.summary ?? undefined,
    blocks: report.blocks,
    revision: report.revision,
  };
  useEffect(() => {
    if (!print) return;
    const timer = window.setTimeout(() => {
      // Printed once: a reload or a return from history shows the report, not the print dialog again.
      const url = new URL(window.location.href);
      url.searchParams.delete('print');
      window.history.replaceState(null, '', url);
      window.print();
    }, PRINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [print]);
  const actions = reportActions({ report: view, bodyRef, onPdf: () => window.print() });
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-(--size-page-gutter) text-foreground">
      <style>{PRINT_CSS}</style>
      <div data-report-print>
        <Section
          title={
            <Button asChild variant="ghost" size="sm" className="-ml-1.5">
              <Link href={`/chat?conversation=${report.sessionId}`}>
                <ChevronLeft />
                Conversation
              </Link>
            </Button>
          }
          actions={<ReportActionBar {...actions} />}
        >
          <article className="space-y-4 p-2">
            <header className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="type-heading-24">{report.title}</h1>
                <Badge variant="outline" data-export="skip">
                  Revision {report.revision}
                </Badge>
              </div>
              {report.summary ? <p className="type-body-14 text-muted-foreground">{report.summary}</p> : null}
            </header>
            <ReportBody report={view} bodyRef={bodyRef} />
          </article>
        </Section>
      </div>
    </main>
  );
}
