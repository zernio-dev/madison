'use client';

import { useAccess } from './access';
import { useState, type ReactNode } from 'react';
import { whoIs } from '@madison/core/madison/owner-identity';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/sonner';
import type { CampaignDetail as CampaignDetailData, CampaignNotes, CheckStatus } from '@madison/core/madison';
import { sentenceEnum } from '@madison/core/madison/format';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';
import { Markdown } from './Markdown';
import { ErrorBanner, getJson, MADISON_QUERY_KEY, POLLING, readError } from './paged-list';
import { ProblemRow } from './ProblemsPanel';
import { ALL_PLATFORMS, useAdsDashboardUrl, usePlatform, type PlatformView } from './platform';
import { useMoment } from './use-moment';

const NOTE_MAX_LENGTH = 2000;
const LATEST_FROM_MADISON = 3;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h4 className="text-sm font-medium text-foreground">{title}</h4>
      {children}
    </section>
  );
}

function StaffNote({ notes, saving, onSave }: { notes: CampaignNotes; saving: boolean; onSave: (note: string | null) => void }) {
  const moment = useMoment();
  const { canChat } = useAccess();
  const [draft, setDraft] = useState(notes.staffNote ?? '');
  const changed = draft.trim() !== (notes.staffNote ?? '');
  const saved =
    notes.staffNoteBy && notes.staffNoteAt ? (
      <span className="text-xs text-muted-foreground">
        Saved by {whoIs(notes.staffNoteBy)}, {moment(notes.staffNoteAt)}
      </span>
    ) : null;
  if (!canChat)
    return (
      <Section title="Staff note">
        <p className={notes.staffNote ? 'whitespace-pre-wrap text-sm text-foreground' : 'text-sm text-muted-foreground'}>
          {notes.staffNote ?? 'No note yet.'}
        </p>
        {saved}
      </Section>
    );
  return (
    <Section title="Staff note">
      <Textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="What the team should know about this campaign"
        maxLength={NOTE_MAX_LENGTH}
        className="min-h-[72px] text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"

          disabled={saving || !changed}
          onClick={() => onSave(draft.trim() || null)}
        >
          {saving ? <Spinner className="h-3.5 w-3.5" /> : null}
          Save note
        </Button>
        {saved}
      </div>
    </Section>
  );
}

export function CampaignDetail({
  detail,
  checks,
  saving,
  onSaveNote,
  onOpenSignals,
}: {
  detail: CampaignDetailData;
  checks: CheckStatus[];
  saving: boolean;
  onSaveNote: (note: string | null) => void;
  onOpenSignals: () => void;
}) {
  const moment = useMoment();
  const adsDashboardUrl = useAdsDashboardUrl();
  const labels = new Map(checks.map((check) => [check.key, check.label]));
  const { notes } = detail;
  return (
    <article className="space-y-5 pt-6" aria-label={detail.campaignName ?? `Campaign ${detail.campaignId}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-medium text-foreground">{detail.campaignName ?? `Campaign ${detail.campaignId}`}</h3>
        {adsDashboardUrl ? (
          <a
            href={adsDashboardUrl}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Numbers in the ads dashboard
          </a>
        ) : null}
      </header>
      <div className="space-y-5">
        <StaffNote key={`${notes.staffNoteAt ?? ''}:${notes.staffNote ?? ''}`} notes={notes} saving={saving} onSave={onSaveNote} />
        <Section title="Madison's note">
          {notes.madisonNote ? (
            <>
              <p className="whitespace-pre-wrap text-sm text-foreground">{notes.madisonNote}</p>
              {notes.madisonNoteAt ? <p className="text-xs text-muted-foreground">Written {moment(notes.madisonNoteAt)}</p> : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Madison has not written about this campaign yet.</p>
          )}
        </Section>
      </div>
      <Section title="Open signals">
        {detail.signals.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing open on this campaign.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
            {detail.signals.map((problem) => (
              <ProblemRow key={problem.id} problem={problem} onSelect={onOpenSignals} />
            ))}
          </ul>
        )}
        {detail.signals.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {detail.signals
              .map((problem) => labels.get(problem.checkKey) ?? problem.checkKey)
              .filter((label, index, all) => all.indexOf(label) === index)
              .join(' · ')}
          </p>
        ) : null}
      </Section>
      <Section title="From Madison">
        {detail.feedItems.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing from Madison about this campaign yet.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
            {detail.feedItems.slice(0, LATEST_FROM_MADISON).map((item) => (
              <li key={item.id} className="flex items-start gap-3 px-4 py-2.5">
                <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-foreground">
                  {sentenceEnum(item.kind)}
                </span>
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="block text-sm font-medium text-foreground">{item.title}</span>
                  <span className="block text-xs text-muted-foreground">{moment(item.publishedAt)}</span>
                  <Markdown className="text-sm text-foreground">{item.body}</Markdown>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </article>
  );
}

async function patchNote({
  campaignId,
  platform,
  note,
}: {
  campaignId: string;
  platform: PlatformView;
  note: string | null;
}): Promise<{ notes: CampaignNotes }> {
  const scope = platform === ALL_PLATFORMS ? {} : { platform };
  const response = await timedFetch(`/api/campaigns/${encodeURIComponent(campaignId)}/note`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ staffNote: note, ...scope }),
  });
  leaveWhenSignedOut(response);
  if (!response.ok) throw new Error(await readError(response, 'The note is not saved. Try again.'));
  return response.json() as Promise<{ notes: CampaignNotes }>;
}

const CAMPAIGNS_KEY = [...MADISON_QUERY_KEY, 'campaigns'];

/** Loads one campaign and saves its staff note; the campaigns list refreshes after a save so its note flag follows. */
export function CampaignDetailPanel({
  campaignId,
  checks,
  onOpenSignals,
  onClose,
}: {
  campaignId: string;
  checks: CheckStatus[];
  onOpenSignals: () => void;
  onClose?: () => void;
}) {
  const queryClient = useQueryClient();
  const platform = usePlatform();
  const url = `/api/campaigns/${encodeURIComponent(campaignId)}${platform === ALL_PLATFORMS ? '' : `?platform=${platform}`}`;
  const detail = useQuery({
    queryKey: [...CAMPAIGNS_KEY, campaignId, platform],
    queryFn: () => getJson<CampaignDetailData>(url),
    ...POLLING,
  });
  const save = useMutation({
    mutationFn: (note: string | null) => patchNote({ campaignId, platform, note }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: CAMPAIGNS_KEY });
      toast.success('Note saved');
    },
    onError: (err: Error) => toast.error(err.message, { duration: 6000 }),
  });
  if (detail.error) return <ErrorBanner message={detail.error.message} leave={onClose} />;
  if (!detail.data) return <Skeleton className="h-64 w-full rounded-sm" />;
  return (
    <CampaignDetail
      detail={detail.data}
      checks={checks}
      saving={save.isPending}
      onSaveNote={(note) => save.mutate(note)}
      onOpenSignals={onOpenSignals}
    />
  );
}
