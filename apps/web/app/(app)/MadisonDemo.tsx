'use client';

import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReviewFeedback, StreamEntry } from '@madison/core/madison';
import PageHeader from '@/components/dashboard/PageHeader';
import { Button } from '@/components/ui/button';
import {
  DEMO_ALERTS,
  DEMO_CAMPAIGNS,
  DEMO_KEYWORD_AUDIT,
  DEMO_KEYWORD_FEED,
  DEMO_KEYWORD_PAGES,
  DEMO_REPORT_IDS,
  DEMO_REPORTS,
} from './demo-fixtures';
import { AUDITS_KEY, DEFAULT_KEYWORDS, KeywordsTab, type KeywordsState } from './KeywordsTab';
import { ALL, MADISON_QUERY_KEY } from './paged-list';
import { StreamList } from './StreamList';
import { AccountsProvider } from './platform';

const DEMO_ACCOUNTS = [
  { customerId: 'demo-google', platform: 'google' as const, timeZone: 'Europe/Madrid' },
  { customerId: 'demo-meta', platform: 'meta' as const, timeZone: 'Europe/Madrid' },
];

const PAGER = { page: 1, limit: 10, loading: false, onPageChange: () => {} };

/** The item page the Keywords tab asks for under its default filters, one per kind; any other filter reads from the server. */
const demoItemsKey = (kind: KeywordsState['kind']) => [
  ...MADISON_QUERY_KEY,
  'keyword-items',
  { auditId: DEMO_KEYWORD_AUDIT.id, kind, campaignId: ALL, matchSource: ALL, verdict: ALL, signal: ALL },
  1,
];

function withFeedback({
  entries,
  itemId,
  feedback,
  note,
}: {
  entries: StreamEntry[];
  itemId: string;
  feedback: ReviewFeedback;
  note: string | undefined;
}): StreamEntry[] {
  return entries.map((entry) =>
    entry.type === 'item' && entry.item.id === itemId
      ? { ...entry, item: { ...entry.item, feedback, feedbackNote: note ?? null, feedbackBy: 'you', feedbackAt: new Date().toISOString() } }
      : entry,
  );
}

function withDismissal({ entries, itemId, dismissed }: { entries: StreamEntry[]; itemId: string; dismissed: boolean }): StreamEntry[] {
  return entries.map((entry) =>
    entry.type === 'item' && entry.item.id === itemId
      ? { ...entry, item: { ...entry.item, dismissedAt: dismissed ? new Date().toISOString() : null } }
      : entry,
  );
}

function withReviewRunning({ entries, itemId }: { entries: StreamEntry[]; itemId: string }): StreamEntry[] {
  return entries.map((entry) =>
    entry.type === 'item' && entry.item.id === itemId
      ? { ...entry, item: { ...entry.item, review: { status: 'running' as const, error: null, finishedAt: null } } }
      : entry,
  );
}

/** One made-up alert, daily report and weekly report, to look at the page without any of the real data: nothing is read or stored. */
export function MadisonDemo() {
  const [alerts, setAlerts] = useState(DEMO_ALERTS);
  const [keywords, setKeywords] = useState<KeywordsState>(DEFAULT_KEYWORDS);
  const [client] = useState(() => {
    const demoClient = new QueryClient();
    for (const reportId of DEMO_REPORT_IDS) demoClient.setQueryData([...MADISON_QUERY_KEY, 'report-campaigns', reportId], DEMO_CAMPAIGNS);
    demoClient.setQueryData(AUDITS_KEY, { items: [DEMO_KEYWORD_AUDIT] });
    for (const kind of ['search-term', 'keyword'] as const) demoClient.setQueryData(demoItemsKey(kind), DEMO_KEYWORD_PAGES[kind]);
    return demoClient;
  });
  return (
    <QueryClientProvider client={client}>
      <AccountsProvider value={DEMO_ACCOUNTS}>
        <main className="flex flex-col gap-(--size-page-gutter) text-foreground">
          <PageHeader
            title="Madison, demo"
            description="Made-up data to look at the alerts and reports. Nothing here is real or stored."
            actions={
              <>
                <Button asChild variant="outline" size="sm">
                  <a href="/chat?demo=1">Chat report</a>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <a href="/brain?demo=1">Brain</a>
                </Button>
              </>
            }
          />
          <section aria-label="Feed" className="space-y-2">
            <h2 className="text-sm font-medium">Feed</h2>
            <StreamList
              page={{ items: alerts, total: alerts.length }}
              pager={PAGER}
              filtered={false}
              currency="EUR"
              timeZone="Europe/Madrid"
              empty="No alerts."
              pending={null}
              reviewing={null}
              onFeedback={(itemId, feedback, note) => setAlerts((entries) => withFeedback({ entries, itemId, feedback, note }))}
              onDismiss={(itemId, dismissed) => setAlerts((entries) => withDismissal({ entries, itemId, dismissed }))}
              onReview={(itemId) => setAlerts((entries) => withReviewRunning({ entries, itemId }))}
              onOpenCampaign={() => {}}
            />
          </section>
          <section aria-label="Reports" className="space-y-2">
            <h2 className="text-sm font-medium">Reports</h2>
            <StreamList
              page={{ items: DEMO_REPORTS, total: DEMO_REPORTS.length }}
              pager={PAGER}
              filtered={false}
              currency="EUR"
              timeZone="Europe/Madrid"
              empty="No reports."
              pending={null}
              reviewing={null}
              onFeedback={() => {}}
              onDismiss={() => {}}
              onReview={() => {}}
              onOpenCampaign={() => {}}
            />
          </section>
          <section aria-label="Keywords" className="space-y-2">
            <h2 className="text-sm font-medium">Keywords</h2>
            <KeywordsTab
              data={DEMO_KEYWORD_FEED}
              state={keywords}
              onChange={(patch) => setKeywords((state) => ({ ...state, ...patch }))}
              onOpenCampaign={() => {}}
            />
          </section>
        </main>
      </AccountsProvider>
    </QueryClientProvider>
  );
}
