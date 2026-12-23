'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { NextRuns, SetupAnswer, SetupStory as SetupStoryState, StoryOutcome, StoryStepId } from '@madison/core/madison';
import { PROVIDER_LABELS } from '@madison/core/madison/providers/providers';
import { hasWorkingAdAccount } from '@madison/core/madison/setup/contract';
import { storyOf } from '@madison/core/madison/setup/story';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { toast } from '@/components/ui/sonner';

import { providerState, useModelStatus } from '../model-provider/model-api';
import { NewRuleButton } from '../rules/NewRuleButton';
import { SUGGESTIONS_QUERY } from '../rules/rules-api';
import { RuleSuggestions } from '../rules/RuleSuggestions';
import { modelNeedOf } from '../rules/RuleWords';
import { useZernioLogin } from '../settings/cloud-keys-api';
import { BrainStep, useBrain } from './BrainStep';
import { CloudModelStep } from './CloudModelStep';
import { AdAccountToChoose, finishSetup, saveStory } from './connect-api';
import { Connections } from './Connections';
import { StoryStep } from './StoryStep';
import type { ConnectReturnState } from './use-connect-return';
import { useNoAdAccount } from './use-no-ad-account';
import { SETUP_KEY } from './use-setup';

const MODEL_LINE = 'Madison thinks with your own model.';

/** The name of each step, and one short line that says what it is for. */
const STEP_TEXT: Record<StoryStepId, { title: string; text: string | null }> = {
  connect: { title: 'Connect your ads', text: 'Madison watches the ad accounts that you choose.' },
  claude: { title: 'Log in to Claude', text: MODEL_LINE },
  brain: { title: 'Teach Madison your company', text: 'From your website, Madison learns what you sell and to whom.' },
  rules: { title: 'Choose your starter alerts', text: 'Madison tells you when one of these happens.' },
  done: { title: 'Madison is ready', text: 'This is what happens next.' },
};

const RUNTIME_TEXT = {
  codex: { title: 'Set up OpenAI', text: MODEL_LINE },
  gemini: { title: 'Set up Gemini', text: MODEL_LINE },
};

/**
 * Step 2 names what runs, from the set-up answer (the agent's `/health`). On Codex (MADISON_PROVIDER=codex, or the page's choice)
 * everything runs on OpenAI, through Codex, and the step asks for its sign-in in place of Claude's; on Gemini, everything runs on
 * Gemini, and the step asks for its key. A provider chosen in the page that the agent names but the set-up answer does not yet is
 * starting (the agent checks it first). One that does not run (the agent cannot start it, or it failed its check) leaves the
 * provider before it running, and the step says so. With no answer of the agent, it claims nothing.
 */
function modelStepText(setup: SetupAnswer, model: ReturnType<typeof useModelStatus>['data']): { title: string; text: string | null } {
  if (setup.cloud) return { title: 'Choose your model', text: MODEL_LINE };
  const runtime = setup.model?.runtime;
  const agent = model?.agent;
  // The agent starts and checks the chosen provider; what ran before runs until then (an agent that reports `starting`).
  if (model && agent?.starting) {
    const { chosen } = providerState(model);
    // The panel of the step says what starts, and the last failure when the agent tries a failed one again.
    if (agent.starting === chosen) return { title: `Set up ${PROVIDER_LABELS[chosen]}`, text: MODEL_LINE };
  }
  if (runtime === 'codex' || runtime === 'gemini') return RUNTIME_TEXT[runtime];
  if (!model || !agent) return STEP_TEXT.claude;
  const { chosen, running } = providerState(model);
  if (chosen === 'claude') return STEP_TEXT.claude;
  const label = PROVIDER_LABELS[chosen];
  // Just switched in the panel below, with an agent from before `starting`: it names the new one while it checks it, and the page
  // looks again until then. Which one ran before, it does not say. A provider of `.env` is never checked while /health answers.
  if (running === chosen && agent.chosenFrom !== 'settings')
    return {
      title: `Set up ${label}`,
      text: `${label} is starting: Madison checks it first. Until it runs, the provider before it keeps running.`,
    };
  // The panel says why it does not run.
  return { title: `Set up ${label}`, text: 'Until it runs, log in to Claude.' };
}

/** What the model's step waits for, by the runtime of the install. */
const WAIT_FOR = {
  claude: 'Log in to Claude first.',
  codex: 'Log in to OpenAI first.',
  gemini: 'Give Madison a Gemini key first.',
} as const;

const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(
    new Date(iso),
  );

/** What comes now, and when. The last button starts the check of a first set-up (`first`); the other times are the scheduler's own. */
function NextRunsList({ nextRuns, first }: { nextRuns: NextRuns | null; first: boolean }) {
  if (!nextRuns) return null;
  const report = (at: string | null) => (at === null ? 'Off' : when(at));
  const rows = [
    first ? { label: 'First check', at: 'Now' } : { label: 'Next check', at: nextRuns.hourly ? when(nextRuns.hourly) : 'Off' },
    { label: 'Daily report', at: report(nextRuns.daily) },
    { label: 'Weekly report', at: report(nextRuns.weekly) },
  ];
  return <Rows rows={rows} />;
}

function Rows({ rows }: { rows: readonly { label: string; at: ReactNode }[] }) {
  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-card">
      {rows.map(({ label, at }) => (
        <li key={label} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground tabular-nums">{at}</span>
        </li>
      ))}
    </ul>
  );
}

/** Closes the notices that would close by themselves. */
function closePassingNotices(): void {
  for (const notice of toast.getToasts()) if (!('duration' in notice && notice.duration === Infinity)) toast.dismiss(notice.id);
}

const STEP_PARAM = 'step';
/** The browser's Back can leave this page before React does: another page's address is not the set-up's to read or to change. */
const onSetupPage = (): boolean => window.location.pathname.endsWith('/setup');
/** The step that the address names, for the browser's Back and Forward, or null. */
const stepOfAddress = (): string | null =>
  typeof window === 'undefined' ? null : new URL(window.location.href).searchParams.get(STEP_PARAM);
/** Back from "Connect Zernio" (`?zernio=<result>`, no step yet): the first step says what came of it, also when it was skipped before. */
const firstStepOfAddress = (): string | null =>
  stepOfAddress() ?? (typeof window !== 'undefined' && new URL(window.location.href).searchParams.has('zernio') ? 'connect' : null);

/** The stored story, or the one of the live state while the database does not answer. */
const storyOfSetup = (setup: SetupAnswer): SetupStoryState =>
  setup.story ?? storyOf({ record: { outcomes: {}, brainRun: null }, live: setup });

/**
 * The first-run page as a short story: one step at a time, in the order of the story's own list, with "Step N of M". The step is kept
 * on the server (`setup.story`), so a reload or a second window opens the same one; it is in the address too (`?step=`), so the
 * browser's Back shows the step before. Back only shows an earlier step; Continue and Skip store the step. Only the brain and the rules
 * can be skipped; a person who has no ad account goes on from the first step without one. The last button opens the app (`onDone`). `held`: a save of the ad accounts runs, or has a result that the person
 * did not read yet.
 */
export function SetupStory({
  setup,
  unread = false,
  held,
  onHeld,
  onDone,
  login,
  firstRun,
}: {
  setup: SetupAnswer;
  /** The last look at the set-up failed, so `setup` is an older one. */
  unread?: boolean;
  held: boolean;
  onHeld: (held: boolean) => void;
  onDone: () => void;
  login: ConnectReturnState;
  /** The set-up was never finished: its end starts the first check. */
  firstRun: boolean;
}) {
  const queryClient = useQueryClient();
  const cloud = setup.cloud === true;
  const connects = useZernioLogin(cloud) !== undefined;
  // The same query as the panel of the model's step: it names the chosen provider in the step's title. The cloud has no such step.
  const model = useModelStatus({ enabled: !cloud });
  const story = storyOfSetup(setup);
  // The agent can miss an answer, or start again. With no word about the login, the story goes past the model's step. The page then
  // stays on its step: a login that is open there ends with the step. A way back to an earlier step is real.
  const [lastCurrent, setLastCurrent] = useState(story.current);
  if (!setup.agentDown && lastCurrent !== story.current) setLastCurrent(story.current);
  // Back from the login of an ad platform: the person started it on the first step, so the page opens that step again, where its row
  // says how it ended.
  const [viewing, setViewing] = useState<string | null>(() => (login.returned ? 'connect' : firstStepOfAddress()));
  const position = (id: string | null) => story.steps.findIndex((step) => step.id === id);
  const stays = setup.agentDown && position(lastCurrent) >= 0 && position(lastCurrent) < position(story.current);
  const current = stays ? lastCurrent : story.current;
  // An earlier step only: another window may have gone back to a step that stopped working.
  const seen = position(viewing);
  const index = seen >= 0 && seen < position(current) ? seen : position(current);
  const step = story.steps[index]!;
  const shown = step.id;
  const brain = useBrain();
  const [filesWait, setFilesWait] = useState(false);
  // A notice of one step ("… is chosen.") does not follow the person to the next: it closes when the step changes. One that waits
  // for the person stays.
  const lastShown = useRef<string | null>(null);
  useEffect(() => {
    const before = lastShown.current;
    lastShown.current = shown;
    if (before !== null && before !== shown) closePassingNotices();
    if (!onSetupPage() || stepOfAddress() === shown) return;
    const url = new URL(window.location.href);
    url.searchParams.set(STEP_PARAM, shown);
    // With no state of ours, Next takes the new address over. With its own state it keeps the old one, and writes it back at the next
    // refresh: then the step is gone, and the parameters of an ad platform's login are back.
    // The first look only names the step; each later one is a place to come back to.
    if (before === null) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
  }, [shown]);
  useEffect(() => {
    const moved = () => {
      if (onSetupPage()) setViewing(stepOfAddress());
    };
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);

  const save = useMutation({
    mutationFn: ({ step: id, outcome }: { step: Exclude<StoryStepId, 'done'>; outcome: StoryOutcome }) => saveStory({ step: id, outcome }),
    onSuccess: async ({ story: next }) => {
      // A look that started before the save would answer the old story after it: it is stopped, and the next poll reads again.
      await queryClient.cancelQueries({ queryKey: SETUP_KEY });
      queryClient.setQueryData<SetupAnswer>(SETUP_KEY, (old) => (old ? { ...old, story: next } : old));
      setLastCurrent(next.current);
      setViewing(null);
      done.reset();
      // A save of another part may have asked for a new look just before: it reads again now.
      void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  const done = useMutation({
    mutationFn: finishSetup,
    onSuccess: onDone,
    // Refused: a login of a step before does not work any more. The page reads it, and goes back to that step. Or a person who went on
    // without an ad account has one to choose now: only the server knows it, and the first step has it.
    onError: (problem) => {
      if (problem instanceof AdAccountToChoose) setViewing('connect');
      void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  const busy = save.isPending || done.isPending;
  const error = save.error ?? done.error;

  // "Save and continue" of the model's key: the agent takes a key in a moment, and then the set-up goes on by itself.
  const [keySaved, setKeySaved] = useState(false);
  const onKeySaved = useCallback(() => setKeySaved(true), []);
  const { mutate: keep } = save;
  useEffect(() => {
    if (!keySaved || (shown === 'claude' && !step.ready)) return;
    setKeySaved(false);
    // Another window, or the story itself, can have gone on already.
    if (shown === 'claude') keep({ step: 'claude', outcome: 'done' });
  }, [keySaved, shown, step.ready, keep]);

  // What the step of the alerts leaves undone, for its button.
  const { data: suggested } = useQuery({ ...SUGGESTIONS_QUERY, enabled: false });
  const [accepted, setAccepted] = useState(false);
  const leavesAlerts = !accepted && (suggested?.items.length ?? 0) > 0;

  const back = index > 0 ? () => (save.reset(), setKeySaved(false), setViewing(story.steps[index - 1]!.id)) : undefined;
  const { title, text } = shown === 'claude' ? modelStepText(setup, model.data) : STEP_TEXT[shown];
  const frame = { number: index + 1, total: story.steps.length, title, text, onBack: back, busy };
  // The step by its name: a slow publish of the brain can end while the person looks at another step.
  const goOn = (id: Exclude<StoryStepId, 'done'>) => () => save.mutate({ step: id, outcome: 'done' });
  const leave = (id: Exclude<StoryStepId, 'done'>) => () => save.mutate({ step: id, outcome: 'skipped' });
  const keyWorks = setup.zernio !== 'no_key' && setup.zernio !== 'wrong_key';
  // Only a hosted workspace that cannot connect Zernio works with a key.
  const asksKey = cloud && !connects;
  const noAdAccount = useNoAdAccount(setup, { enabled: shown === 'connect' });
  const addZernio = asksKey ? 'Add your Zernio key first.' : 'Connect Zernio first.';

  const connect = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label="Connect an ad account"
      disabled={busy}
      onClick={() => {
        done.reset();
        setViewing('connect');
      }}
    >
      Connect
    </Button>
  );

  let body;
  switch (shown) {
    case 'connect':
      body = (
        <StoryStep
          {...frame}
          onContinue={goOn('connect')}
          canContinue={step.ready && !held}
          waitFor={held ? 'Wait for the save to finish.' : keyWorks ? 'Choose an ad account first.' : addZernio}
          {...(noAdAccount && !held
            ? {
                onSkip: () => save.mutate({ step: 'connect', outcome: 'no_ad_account' }),
                skipLabel: 'Continue without an ad account',
                waitFor: null,
              }
            : {})}
        >
          <Connections setup={setup} unread={unread} onHeld={onHeld} guided part="connect" login={login} />
        </StoryStep>
      );
      break;
    case 'claude':
      body = (
        <StoryStep
          {...frame}
          onContinue={goOn('claude')}
          canContinue={step.ready}
          waitFor={keySaved ? 'Madison is checking the key…' : WAIT_FOR[setup.model?.runtime ?? 'claude']}
          onKeySaved={step.ready ? undefined : onKeySaved}
        >
          {cloud ? <CloudModelStep ready={step.ready} onSaved={onKeySaved} /> : <Connections setup={setup} guided part="claude" />}
        </StoryStep>
      );
      break;
    case 'brain': {
      // One main button at a time: the form's Build, then Publish while files wait, then Continue.
      const filled = brain.data?.starter === false || (Boolean(story.brainRun) && !filesWait);
      body = (
        <StoryStep
          {...frame}
          text={filled ? text : `${text} You can also do this later on the Brain page.`}
          onContinue={filled ? goOn('brain') : undefined}
          onSkip={filled ? undefined : leave('brain')}
          skipLabel={filesWait ? 'Continue without publishing' : 'Skip'}
        >
          <BrainStep setup={setup} onFilesWait={setFilesWait} onPublished={goOn('brain')} onModel={() => setViewing('claude')} />
        </StoryStep>
      );
      break;
    }
    case 'rules':
      body = (
        <StoryStep {...frame} onContinue={goOn('rules')} continueLabel={leavesAlerts ? 'Continue without these alerts' : 'Continue'}>
          <RuleSuggestions hideWhenEmpty={false} quiet onAccepted={() => setAccepted(true)} />
          <NewRuleButton needs={modelNeedOf({ setup, owner: true })} />
        </StoryStep>
      );
      break;
    case 'done':
      body = (
        <StoryStep
          {...frame}
          text={hasWorkingAdAccount(setup.ads) ? text : 'One thing is still missing.'}
          continueLabel={done.isPending ? 'Opening…' : 'Open Madison'}
          onContinue={() => done.mutate()}
          canContinue={!held}
          waitFor="Wait for the save to finish."
        >
          {hasWorkingAdAccount(setup.ads) ? (
            <NextRunsList nextRuns={setup.nextRuns} first={firstRun} />
          ) : (
            // Nothing runs yet. An ad account is the one thing that can be missing here: with no Zernio or no model, the story shows that step.
            <Rows rows={[{ label: 'Ad account', at: connect }]} />
          )}
        </StoryStep>
      );
      break;
  }
  return (
    <div className="space-y-3">
      {error ? <Callout tone="danger">{error.message}</Callout> : null}
      {body}
    </div>
  );
}
