'use client';

import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { SetupAnswer } from '@madison/core/madison';
import type { Brain } from '@madison/core/madison/brain/contract';
import type { StagedConflict } from '@madison/core/madison/brain/store/chat-staged';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { CHOICE_TILE, CHOSEN_TILE } from '@/components/ui/choice-tile';
import { Folder, Globe, Upload } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { WaitStatus } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';
import { cn } from '@/libs/design-system';
import { withLocalMoments } from '@madison/core/limits/retry-time';
import { ownerText } from '@madison/errors';

import { useBrainImport } from '../brain/BrainTransfer';
import { FolderZipError, zipPickedFolder } from '../brain/folder-zip';
import { ChatApiError, changedAgain, conflictOf, decideStaged, interruptTurn } from '../chat/chat-api';
import { ChangedFiles, StagedFileRow } from '../chat/StagedFiles';
import { getJson, MADISON_QUERY_KEY, postJson } from '../paged-list';
import { NoModelGiven, useModelNeed } from '../model-provider/model-need';
import { brainRunQuery, type BuildState, failureOf, NOT_FINISHED, runAgain, type StagedFile } from './brain-run';
import { saveStory } from './connect-api';
import { keepTyped, type Typed, typedBefore } from './brain-form';
import { SetupStep } from './SetupStep';
import { StoryAction } from './StoryAction';
import { SETUP_KEY } from './use-setup';

const RUN_POLL_MS = 10 * 1000;
/** Everything the app read of the brain, here and on the Brain page: an import and a publish make it read again. */
const ALL_OF_BRAIN = [...MADISON_QUERY_KEY, 'brain'];
const BRAIN_KEY = [...ALL_OF_BRAIN, 'live'];

/** The brain, for the step and for its Continue: done once it is not the example any more. */
export function useBrain() {
  return useQuery({ queryKey: BRAIN_KEY, queryFn: () => getJson<Brain>('/api/brain'), staleTime: 60 * 1000, retry: false });
}

type Choice = 'import' | 'website';

const RUN_TEXT: Record<string, string> = {
  queued: 'Madison is building your brain.',
  running: 'Madison is building your brain.',
  waiting: 'Madison needs you in the chat.',
  idle: 'Madison has finished.',
};

/** Said when a build has run for a while: it is not stuck, and nobody has to wait here. */
const BUILD_TIME = 'A build takes several minutes. It goes on if you leave this page.';
const BUILD_TIME_MS = 60 * 1000;

/** Why the build failed. An owner does the set-up, and the button beside it opens the model: Settings is closed until the end. */
const reasonHere = (text: string) => ownerText(withLocalMoments(text), { at: 'setup' });

const STATUS_WORD: Record<StagedFile['status'], string> = { added: 'new', modified: 'changed', deleted: 'removed' };

/**
 * A website run: its state while Madison works, then the brain files it wrote and one button that publishes them to the
 * brain, here in the step (the chat shows the same files with their changes). `onBuild`: where the run is, for the buttons of the step's
 * frame. Once published, the set-up goes on by itself (`onPublished`). A run that ends with no file says why, and so does one that failed,
 * also when it wrote files before: then, and after a stop, Try again has Madison go on.
 */
function RunState({
  id,
  onGone,
  onBuild,
  onAgain,
  onPublished,
  onModel,
}: {
  id: string;
  onGone: () => void;
  onBuild: (state: BuildState | null) => void;
  /** Madison goes on in this chat: the same one, or a new one. */
  onAgain: (id: string) => void;
  /** Opens the step of the model: a build that failed there needs its login again. */
  onModel: () => void;
  onPublished: () => void;
}) {
  const { withModel } = useModelNeed();
  const queryClient = useQueryClient();
  const { waiting, problem, run: wait } = useWait();
  const [deciding, setDeciding] = useState<'approve' | 'reject' | 'over' | 'again'>('approve');
  const [discarded, setDiscarded] = useState(false);
  // The files that changed in the brain after the run started, once a publish is refused for them.
  const [conflict, setConflict] = useState<StagedConflict | null>(null);
  /** They changed once more after the person chose to publish over them. */
  const [again, setAgain] = useState(false);
  /** The last publish was refused, for another reason than such files. */
  const [refused, setRefused] = useState(false);
  const {
    data: run,
    error,
    isFetched,
    dataUpdatedAt,
  } = useQuery({
    ...brainRunQuery(id),
    refetchInterval: RUN_POLL_MS,
  });
  // At each answer: `dataUpdatedAt` changes with every poll, and the callbacks are stable.
  useEffect(() => {
    if (run === null || run?.status === 'closed') onGone();
    // Not during a decision: it waits for its own read of the brain, and a new one would start that again at each poll.
    else if (run?.status === 'idle' && !waiting) void queryClient.invalidateQueries({ queryKey: ALL_OF_BRAIN }, { cancelRefetch: false });
  }, [run, dataUpdatedAt, waiting, onGone, queryClient]);
  const staged = run?.status === 'idle' ? run.staged : [];
  const filesWait = staged.length > 0;
  const failure = discarded ? null : failureOf(run);
  const failed = failure !== null;
  const stopped = run?.status === 'idle' && !discarded && run.end?.stopped === true;
  // Not known until the first answer. When no answer comes, the way on stays open: the server says what the step is worth.
  const build = run === undefined && !isFetched ? 'reading' : run?.status !== 'idle' ? 'works' : filesWait ? 'files' : 'ended';
  // Before the page is drawn: no way on shows for a moment and goes again.
  useLayoutEffect(() => {
    onBuild(build);
    return () => onBuild(null);
  }, [build, onBuild]);
  const end = run?.status === 'idle' && !filesWait && !discarded && !failed && !stopped ? (run.end ?? null) : null;

  async function decide(decision: 'approve' | 'reject') {
    setDeciding(decision);
    const lookAgain = () => {
      // The texts, the files and the space of the Brain page, for when it opens again.
      for (const part of ['brain-file', 'company-tree', 'brain-storage'])
        void queryClient.invalidateQueries({ queryKey: [...MADISON_QUERY_KEY, part] });
      return queryClient.invalidateQueries({ queryKey: ALL_OF_BRAIN });
    };
    let published = false;
    setRefused(false);
    const answered = await wait(
      async () => {
        try {
          await decideStaged({ sessionId: id, decision, version: run?.version ?? null, over: conflict });
        } catch (err) {
          // With no answer the publish can still be done, also when the server had none from the chat's own service (a 5xx). So the
          // step looks before it says anything: a brain that is not the example any more is published.
          const sure = err instanceof ChatApiError && err.status < 500;
          if (decision === 'approve' && !sure) {
            await lookAgain();
            published = queryClient.getQueryData<Brain>(BRAIN_KEY)?.starter === false;
            if (published) return;
          }
          const changed = conflictOf(err);
          setAgain(changedAgain(changed, conflict));
          setConflict(changed);
          setRefused(!changed && decision === 'approve' && sure);
          if (!changed) throw err;
          return;
        }
        setConflict(null);
        setDiscarded(decision === 'reject');
        await lookAgain();
        published = decision === 'approve';
      },
      decision === 'approve' ? 'The files are not published. They are still here.' : 'The files are not discarded. Try again.',
    );
    // With no answer it can still be done.
    if (!answered) void lookAgain();
    void queryClient.invalidateQueries({ queryKey: brainRunQuery(id).queryKey });
    if (published) onPublished();
  }

  /** Stops the build before the step forgets its chat: until the end of the set-up nobody could open that chat and stop it. */
  async function startOver() {
    setDeciding('over');
    const stopped = run?.status === 'idle' || (await wait(() => interruptTurn(id), 'Madison did not stop the build. Try again.'));
    if (stopped) onGone();
  }

  async function tryAgain() {
    setDeciding('again');
    await wait(async () => {
      const again = await withModel(() => runAgain(id)).catch(noModel);
      if (!again) return;
      onAgain(again);
      await queryClient.invalidateQueries({ queryKey: brainRunQuery(id).queryKey });
    }, 'Madison did not start again. Try again.');
  }
  const againButton = (main: boolean) => (
    <Button
      size={main ? 'lg' : 'sm'}
      variant={main ? 'default' : 'outline'}
      onClick={() => void tryAgain()}
      disabled={waiting}
      loading={waiting && deciding === 'again'}
    >
      {waiting && deciding === 'again' ? 'Starting…' : 'Try again'}
    </Button>
  );

  const filesLine =
    staged.length === 1
      ? 'Madison wrote 1 brain file. Publish it to use it.'
      : `Madison wrote ${staged.length} brain files. Publish them to use them.`;
  const line = error
    ? 'Madison cannot see the build now. This page looks again by itself.'
    : !run
      ? 'Starting…'
      : run.status === 'idle'
        ? failed
          ? NOT_FINISHED
          : stopped
            ? 'The build was stopped.'
            : filesWait
              ? filesLine
              : discarded
                ? 'You discarded these brain files. Start over, or ask Madison for others in the chat.'
                : 'Madison has finished, with no brain file to publish.'
        : (RUN_TEXT[run.status] ?? '');
  const works = !error && (!run || run.status === 'queued' || run.status === 'running');
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {works ? (
          <WaitStatus text={line} slowText={BUILD_TIME} slowMs={BUILD_TIME_MS} className="min-w-0 flex-1 basis-56" />
        ) : (
          <p className="type-body" role="status">
            {line}
          </p>
        )}
        <Button asChild size="sm" variant="outline">
          {/* A full load: another window can have finished the set-up, and a move of the router would keep its frame. */}
          <a href={`/chat?conversation=${id}`}>Open the chat</a>
        </Button>
      </div>
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {end ? (
        <Callout
          tone={end.error ? 'danger' : 'info'}
          action={
            end.error ? (
              <Button size="sm" variant="outline" onClick={onModel}>
                Check the model
              </Button>
            ) : undefined
          }
        >
          {end.error ? reasonHere(end.text) : withLocalMoments(end.text)}
        </Callout>
      ) : null}
      {failure ? (
        <Callout
          tone="neutral"
          action={
            <Button size="sm" variant="outline" onClick={onModel}>
              Check the model
            </Button>
          }
        >
          {reasonHere(failure)}
        </Callout>
      ) : null}
      {(failed || stopped) && filesWait ? <p className="type-body">{filesLine}</p> : null}
      {conflict && staged.length > 0 ? (
        <div className="max-h-96 overflow-y-auto">
          <ChangedFiles conflict={conflict} again={again} />
        </div>
      ) : null}
      {staged.length > 0 ? (
        <ul aria-label="Brain files to publish" className="max-h-96 space-y-1 overflow-y-auto rounded-md border border-border p-2">
          {staged.map((file) =>
            file.diff ? (
              <StagedFileRow key={file.path} file={file} defaultOpen={false} />
            ) : (
              <li key={file.path} className="flex items-center justify-between gap-3 type-body">
                <span className="truncate font-mono text-xs">{file.path}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{STATUS_WORD[file.status]}</span>
              </li>
            ),
          )}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {staged.length > 0 ? (
          <StoryAction>
            <Button size="lg" onClick={() => void decide('approve')} disabled={waiting} loading={waiting && deciding === 'approve'}>
              {waiting && deciding === 'approve'
                ? 'Publishing…'
                : conflict
                  ? 'Publish my version'
                  : refused
                    ? 'Publish again'
                    : 'Publish to the brain'}
            </Button>
          </StoryAction>
        ) : null}
        {conflict && staged.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void decide('reject')}
            disabled={waiting}
            loading={waiting && deciding === 'reject'}
          >
            {waiting && deciding === 'reject' ? 'Discarding…' : 'Discard'}
          </Button>
        ) : null}
        {failed || stopped ? filesWait ? againButton(false) : <StoryAction>{againButton(true)}</StoryAction> : null}
        <Button size="sm" variant="ghost" onClick={() => void startOver()} disabled={waiting} loading={waiting && deciding === 'over'}>
          Start over
        </Button>
      </div>
      {waiting ? <WaitStatus /> : null}
    </>
  );
}

/** The two choices, as two tiles: the chosen one has the dark frame. */
function ChoiceToggle({ value, onChange }: { value: Choice; onChange: (choice: Choice) => void }) {
  const options: Array<{ choice: Choice; label: string; icon: typeof Upload }> = [
    { choice: 'website', label: 'From a website', icon: Globe },
    { choice: 'import', label: 'Import', icon: Upload },
  ];
  return (
    <div role="radiogroup" aria-label="How to fill the brain" className="grid grid-cols-2 gap-2">
      {options.map(({ choice, label, icon: Icon }) => {
        const chosen = choice === value;
        return (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={chosen}
            onClick={() => onChange(choice)}
            className={cn(CHOICE_TILE, 'focus-visible:outline-2 focus-visible:outline-ring', chosen && CHOSEN_TILE)}
          >
            <Icon aria-hidden className="size-5" />
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** A zip of the Brain page's Export, or a folder: the browser packs the folder as a zip. Both go to the same import and its checks. */
function ImportChoice({ cloud }: { cloud: boolean }) {
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [packing, setPacking] = useState(false);
  const { choose, reading, importing, dialog } = useBrainImport({ cloud });
  const busy = packing || reading !== null || importing;

  const pickZip = (file: File | undefined) => {
    if (zipInput.current) zipInput.current.value = '';
    if (file) void choose(file, file.name);
  };
  const pickFolder = async (files: FileList | null) => {
    const list = files ? Array.from(files) : [];
    if (folderInput.current) folderInput.current.value = '';
    if (list.length === 0) return;
    const name = list[0]!.webkitRelativePath.split('/')[0] || 'folder';
    setPacking(true);
    try {
      await choose(await zipPickedFolder(list), name);
    } catch (error) {
      toast.error("This folder can't be imported", {
        description: error instanceof FolderZipError ? error.message : error instanceof Error ? error.message : undefined,
      });
    } finally {
      setPacking(false);
    }
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy} loading={reading !== null && !packing} onClick={() => zipInput.current?.click()}>
        {reading && !packing ? null : <Upload aria-hidden />} {reading && !packing ? reading : 'Choose a zip'}
      </Button>
      <Button size="sm" variant="outline" disabled={busy} loading={packing} onClick={() => folderInput.current?.click()}>
        {packing ? null : <Folder aria-hidden />} {packing ? 'Reading…' : 'Choose a folder'}
      </Button>
      <input
        ref={zipInput}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        aria-label="Zip of a brain to import"
        onChange={(event) => pickZip(event.target.files?.[0])}
      />
      <input
        ref={folderInput}
        type="file"
        className="hidden"
        aria-label="Folder of a brain to import"
        // The browser picks a folder, and gives its files with their paths inside it.
        webkitdirectory=""
        multiple
        onChange={(event) => void pickFolder(event.target.files)}
      />
      {packing || reading ? <WaitStatus className="basis-full" /> : null}
      {dialog}
    </div>
  );
}

/** The person closed the panel of the model: nothing started, and there is no fault to show. */
function noModel(error: unknown): null {
  if (error instanceof NoModelGiven) return null;
  throw error;
}

/**
 * The brand and its website: Madison builds the brain in a chat, reading the site with its web tools (web_fetch on every runtime).
 */
function WebsiteChoice({
  brand,
  website,
  onType,
  onStarted,
}: {
  brand: string;
  website: string;
  onType: (typed: Typed) => void;
  onStarted: (id: string) => void;
}) {
  const { waiting: starting, problem, run } = useWait();
  const { withModel } = useModelNeed();

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      const started = await withModel(() =>
        postJson<{ sessionId: string }>(
          '/api/setup/brain',
          { brand, website },
          { next: 'The build can still start: look in the chat before you try again.' },
        ),
      ).catch(noModel);
      if (started) onStarted(started.sessionId);
    }, 'Madison could not start the build. Try again.');
  }

  return (
    <form id="brain-website-form" onSubmit={start} className="space-y-6 pt-2">
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      <div className="grid gap-2 @md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="brain-brand">Brand name</Label>
          <Input
            id="brain-brand"
            name="brand"
            value={brand}
            onChange={(event) => onType({ brand: event.target.value })}
            required
            maxLength={80}
            disabled={starting}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="brain-website">Website</Label>
          <Input
            id="brain-website"
            name="website"
            value={website}
            onChange={(event) => onType({ website: event.target.value })}
            placeholder="yourbrand.com"
            required
            inputMode="url"
            disabled={starting}
          />
        </div>
      </div>
      <StoryAction>
        <Button type="submit" form="brain-website-form" size="lg" loading={starting}>
          {starting ? 'Starting…' : 'Build my brain'}
        </Button>
      </StoryAction>
      {starting ? <WaitStatus /> : null}
    </form>
  );
}

/**
 * The body of the Brain step of the first-run page, which is optional (the story's frame has Skip): fill the company brain by an
 * import (a zip or a folder) or from the brand's website. The Brain page offers each choice later. The chat of a website run is
 * kept by the server (`story.brainRun`), so every window shows it.
 */
export function BrainStep({
  setup,
  onBuild,
  onPublished,
  onModel,
}: {
  setup: SetupAnswer;
  /** Where the build of the brain is; null while the step shows none. */
  onBuild: (state: BuildState | null) => void;
  onPublished: () => void;
  onModel: () => void;
}) {
  const queryClient = useQueryClient();
  const brain = useBrain();
  // The run that this window started, until the server's answer has it, and the one that this window forgot, until the server's
  // answer has that too.
  const [started, setStarted] = useState<string | null>(null);
  const [forgotten, setForgotten] = useState<string | null>(null);
  const kept = started ?? setup.story?.brainRun ?? null;
  const run = kept === forgotten ? null : kept;
  const forgetRun = useCallback(() => {
    setStarted(null);
    setForgotten(run);
    void saveStory({ brainRun: null, ...(run ? { was: run } : {}) })
      .catch(() => undefined)
      .finally(() => void queryClient.invalidateQueries({ queryKey: SETUP_KEY }));
  }, [queryClient, run]);
  const keepRun = (id: string) => {
    setStarted(id);
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  };
  // A new person has a website, and no zip.
  const [choice, setChoice] = useState<Choice>('website');
  const [typed, setTyped] = useState<Typed>(typedBefore);
  const type = (next: Partial<Typed>) =>
    setTyped((before) => {
      keepTyped({ ...before, ...next });
      return { ...before, ...next };
    });

  // Not read yet, or never read (an agent service from before, or down): the step has nothing to offer. A later read that fails
  // keeps the last answer.
  if (!brain.data)
    return brain.isPending ? (
      <Skeleton className="h-24 w-full" aria-label="Loading the brain" />
    ) : (
      <p className="type-body text-muted-foreground">The brain can't be read now. Skip this step, and fill it later on the Brain page.</p>
    );
  if (!brain.data.starter) return <SetupStep title="Your brain" state="done" line="Madison knows your company." />;
  if (run)
    return (
      <RunState key={run} id={run} onGone={forgetRun} onBuild={onBuild} onAgain={keepRun} onPublished={onPublished} onModel={onModel} />
    );

  return (
    <>
      <ChoiceToggle value={choice} onChange={setChoice} />
      {choice === 'import' ? (
        <ImportChoice cloud={setup.cloud === true} />
      ) : (
        <WebsiteChoice
          brand={typed.brand ?? (setup.company && !setup.company.asksName ? (setup.company.name ?? '') : '')}
          website={typed.website ?? ''}
          onType={type}
          onStarted={keepRun}
        />
      )}
    </>
  );
}
