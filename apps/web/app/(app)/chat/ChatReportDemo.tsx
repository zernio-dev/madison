'use client';

import { useMemo, useRef, useState } from 'react';
import { DEMO_CHAT_EVENTS } from '../demo-fixtures';
import { ChatThread } from './ChatThread';
import { Button } from '@/components/ui/button';
import { DEMO_AD_CHANGE_EVENTS, DEMO_AD_CHANGE_LIST, demoDecide } from './demo-ad-changes';
import { ReportDrawer, ReportsProvider, reportViewOf } from './ReportArtifact';
import { StagedChangesSidebar } from './StagedChangesSidebar';
import { applyEvent, emptyTranscript, openChatState } from './transcript';
import { usePanelWidths } from './use-panel-widths';

/** A made-up conversation with one published report and a batch of staged ad changes, to look at the report card, the sidebar and the drawer without madison-agentd. */
export function ChatReportDemo() {
  const transcript = useMemo(
    () =>
      [...DEMO_CHAT_EVENTS, ...DEMO_AD_CHANGE_EVENTS].reduce(applyEvent, emptyTranscript({ status: 'idle', permissionMode: 'default' })),
    [],
  );
  const { layoutRef, staged } = usePanelWidths();
  const [openId, setOpenId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const context = useMemo(() => ({ reports: transcript.reports, open: setOpenId }), [transcript.reports]);
  const shown = openId ? (transcript.reports[openId] ?? null) : null;
  return (
    <ReportsProvider value={context}>
      <div ref={layoutRef} className="-m-(--size-page-gutter) flex h-[calc(100%+2*var(--size-page-gutter))] min-h-0 text-foreground">
        <section aria-label="Chat with Madison" className="flex min-w-0 flex-1 flex-col">
          <ChatThread
            transcript={transcript}
            state={openChatState({ transcript, sending: false, liveSince: transcript.lastSeq })}
            loading={false}
            liveSince={transcript.lastSeq}
            outgoing={null}
            respondingTo={null}
            onRespond={() => {}}
          />
          {/* Below `xl` the panel is a drawer, as in a real chat. */}
          <div className="shrink-0 p-2 xl:hidden">
            <section
              aria-label="Waiting for approval"
              className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 py-1 pl-3 pr-1 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{DEMO_AD_CHANGE_LIST.length} ad changes wait for your approval</span>
              <Button type="button" variant="outline" size="sm" onClick={() => setDrawerOpen(true)} className="shrink-0">
                Review
              </Button>
            </section>
          </div>
        </section>
        <StagedChangesSidebar
          sessionId={null}
          demoAdChanges={DEMO_AD_CHANGE_LIST}
          demoDecide={demoDecide}
          staged={[]}
          lastDecision={null}
          busy={false}
          deciding={false}
          decisionError={null}
          width={staged}
          onDecide={() => {}}
          plan={null}
          reports={Object.values(transcript.reports)}
          onOpenReport={setOpenId}
          drawerOpen={drawerOpen}
          onDrawerOpenChange={setDrawerOpen}
        />
        <ReportDrawer report={shown ? reportViewOf(shown) : null} bodyRef={bodyRef} onClose={() => setOpenId(null)} />
      </div>
    </ReportsProvider>
  );
}
