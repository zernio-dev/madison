'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { NextRuns, SetupAnswer, SetupStory as SetupStoryState, StoryOutcome, StoryStepId } from '@madison/core/madison';
import { hasModel, hasWorkingAdAccount, loginNeeded } from '@madison/core/madison/setup/contract';
import { keepBrainStep, storyOf, withoutBrainStep } from '@madison/core/madison/setup/story';

import { Button } from '@/components/ui/button';
import { Callout, RetryCallout } from '@/components/ui/callout';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/sonner';
import { useBackFromZernio } from '@/libs/auth/start-zernio-login';

import { ModelPanel } from '../model-provider/ModelPanel';
import { NewRuleButton } from '../rules/NewRuleButton';
import { SUGGESTIONS_QUERY } from '../rules/rules-api';
import { RuleSuggestions } from '../rules/RuleSuggestions';
import { modelNeedOf } from '../rules/RuleWords';
import { useCloudKeys } from '../settings/cloud-keys-api';
import { AllowChanges, CHANGES_WAIT, STILL_VIEWS, TO_ALLOW, useResult, VIEWS_ONLY } from '../settings/ZernioLoginField';
import type { BuildState } from './brain-run';
import { BrainStep, useBrain } from './BrainStep';
import { AdAccountToChoose, finishSetup, NotConnected, saveStory } from './connect-api';
import { Connections } from './Connections';
import { StoryStep } from './StoryStep';
import type { ConnectReturnState } from './use-connect-return';
import { useNoAdAccount } from './use-no-ad-account';
import { useRulesStatus } from './use-rules-status';
import { SETUP_KEY } from './use-setup';

/** The name of each step, and one short line that says what it is for. */
const STEP_TEXT: Record<StoryStepId, { title: string; text: string | null }> = {
  connect: { title: 'Connect your ads', text: 'Madison watches the ad accounts that you choose.' },
  brain: { title: 'Teach Madison your company', text: 'From your website, Madison learns what you sell and to whom.' },
  rules: { title: 'Choose your starter alerts', text: 'Madison tells you when one of these happens.' },
  done: { title: 'Madison is ready', text: 'This is what happens next.' },
};

const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(
    new Date(iso),
  );

/**
 * What comes now, and when. The last button starts the check of a first set-up that had none yet (`first`); the other times are the
 * scheduler's own.
 * The daily and the weekly check end in Madison's review, so without a model (`noModel`) only the check is on the list.
 */
function NextRunsList({ nextRuns, first, noModel }: { nextRuns: NextRuns | null; first: boolean; noModel: boolean }) {
  if (!nextRuns) return null;
  const next = (at: string | null) => (at === null ? 'Off' : when(at));
  const rows = [
    first ? { label: 'First check', at: 'Now' } : { label: 'Next check', at: next(nextRuns.hourly) },
    ...(noModel
      ? []
      : [
          { label: 'Daily check', at: next(nextRuns.daily) },
          { label: 'Weekly check', at: next(nextRuns.weekly) },
        ]),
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
  rests = false,
  held,
  onHeld,
  onDone,
  login,
  firstRun,
}: {
  setup: SetupAnswer;
  /** The last look at the set-up failed, so `setup` is an older one. */
  unread?: boolean;
  /** The page does not look often any more (useSetupLooks). */
  rests?: boolean;
  held: boolean;
  onHeld: (held: boolean) => void;
  onDone: () => void;
  login: ConnectReturnState;
  /** The set-up was never finished: its end starts the first check. */
  firstRun: boolean;
}) {
  const queryClient = useQueryClient();
  const cloud = setup.cloud === true;
  const rights = useCloudKeys({ enabled: cloud });
  const { data: keys } = rights;
  const zernioLogin = keys?.zernioLogin;
  const connects = zernioLogin !== undefined;
  // The agent service can miss an answer, or start again: then nothing says whether there is a model, and the brain keeps its step.
  const live = storyOfSetup(setup);
  const [lastClear, setLastClear] = useState<{ of: SetupAnswer | null; story: SetupStoryState | null }>({ of: null, story: null });
  // The login or the key can also go while the person is on that step: they stay on it, and its button opens the panel of the model.
  const onBrain = lastClear.story?.current === 'brain';
  const clear = hasModel(setup) || (loginNeeded(setup) && !onBrain);
  if (clear && lastClear.of !== setup) setLastClear({ of: setup, story: live });
  const known = clear ? live : keepBrainStep(live, lastClear.story);
  const [pastBrain, setPastBrain] = useState(false);
  const story = pastBrain ? withoutBrainStep(known) : known;
  // Back from the login of an ad platform: the person started it on the first step, so the page opens that step again, where its row
  // says how it ended.
  const [viewing, setViewing] = useState<string | null>(() => (login.returned ? 'connect' : firstStepOfAddress()));
  const position = (id: string | null) => story.steps.findIndex((step) => step.id === id);
  const { current } = story;
  // An earlier step only: another window may have gone back to a step that stopped working.
  const seen = position(viewing);
  const index = seen >= 0 && seen < position(current) ? seen : position(current);
  const step = story.steps[index]!;
  const shown = step.id;
  // Only when it is clear that there is no model: with an answer missing, the step of the brain can still come.
  if (!pastBrain && clear && shown !== 'connect' && !story.steps.some(({ id }) => id === 'brain')) setPastBrain(true);
  const brain = useBrain();
  const [build, setBuild] = useState<BuildState | null>(null);
  const [asksModel, setAsksModel] = useState(false);
  const closeModel = useCallback(() => setAsksModel(false), []);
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
      if (!onSetupPage()) return;
      setAsksModel(false);
      setViewing(stepOfAddress());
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
      setLastClear({ of: null, story: next });
      setViewing(null);
      done.reset();
      // A save of another part may have asked for a new look just before: it reads again now.
      void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  const done = useMutation({
    mutationFn: finishSetup,
    onSuccess: onDone,
    // Refused: Zernio does not work any more. The page opens that step, which says what is wrong. Or a person who went on
    // without an ad account has one to choose now: only the server knows it, and the first step has it.
    onError: (problem) => {
      if (problem instanceof AdAccountToChoose || problem instanceof NotConnected) setViewing('connect');
      void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  // After the answer too, until the page leaves. It can come back from the cache of the browser.
  const opening = done.isPending || done.isSuccess;
  useBackFromZernio(() => done.reset());
  const busy = save.isPending || opening;
  // "Choose an ad account first." is over once one is chosen.
  const chosenSince = done.error instanceof AdAccountToChoose && hasWorkingAdAccount(setup.ads);
  const error = save.error ?? (chosenSince || done.error instanceof NotConnected ? null : done.error);

  const { mutate: keep } = save;

  // What the step of the alerts leaves undone, for its button.
  const { data: suggested } = useQuery({ ...SUGGESTIONS_QUERY, enabled: false });
  const [accepted, setAccepted] = useState(false);
  const leavesAlerts = !accepted && (suggested?.items.length ?? 0) > 0;

  const back = index > 0 ? () => (save.reset(), setViewing(story.steps[index - 1]!.id)) : undefined;
  const { title, text } = STEP_TEXT[shown];
  const frame = { number: index + 1, total: story.steps.length, title, text, onBack: back, busy };
  // The step by its name: a slow publish of the brain can end while the person looks at another step.
  const goOn = (id: Exclude<StoryStepId, 'done'>) => () => save.mutate({ step: id, outcome: 'done' });
  const leave = (id: Exclude<StoryStepId, 'done'>) => () => save.mutate({ step: id, outcome: 'skipped' });
  const keyWorks = setup.zernio !== 'no_key' && setup.zernio !== 'wrong_key';
  // Only a hosted workspace that cannot connect Zernio works with a key.
  const asksKey = cloud && !connects;
  // Zernio has not answered yet: a press on Continue waits for the answer, which the page asks for already, and for a save of an ad
  // account that began after the press.
  const checking = setup.ads.some((connection) => connection.checking);
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!pressed || checking || held) return;
    setPressed(false);
    if (shown === 'connect' && step.ready) keep({ step: 'connect', outcome: 'done' });
  }, [pressed, checking, held, shown, step.ready, keep]);
  const noAdAccount = useNoAdAccount(setup, { enabled: shown === 'connect' && !checking });
  // Zernio gives no answer, so nobody can choose here now. A person who went past this step before goes back to where they were.
  const returns = !checking && setup.zernio === 'unknown' && !step.ready && index < position(current);
  // An ad account is chosen, and the login may only read: Madison cannot make its alerts, so the way to allow it is the main button.
  const readsOnly =
    keys?.canChange === true && zernioLogin?.state === 'connected' && !zernioLogin.mayWrite && hasWorkingAdAccount(setup.ads);
  const asksRight = readsOnly && setup.zernio === 'connected' && step.ready && !held;
  // The login could do more before: then the alerts can be there.
  const alerts = useRulesStatus(readsOnly && shown === 'done');
  const hasNoAlerts = readsOnly && !alerts.data?.some(({ state }) => state === 'ready');
  // What the last step waits for before it says that all is ready, or that the alerts are missing.
  const waitsFor = !cloud || !hasWorkingAdAccount(setup.ads) ? null : !keys ? rights : readsOnly && !alerts.data ? alerts : null;
  // The person was at Zernio for the right, and came back without it.
  const still = useResult() === 'still-read-only';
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
    case 'connect': {
      const next = checking ? () => setPressed(true) : returns ? () => (save.reset(), done.reset(), setViewing(null)) : goOn('connect');
      body = (
        <StoryStep
          {...frame}
          text={asksRight ? (still ? `${STILL_VIEWS} ${TO_ALLOW}` : CHANGES_WAIT) : text}
          busy={busy || pressed}
          onContinue={next}
          canContinue={(step.ready || returns || checking) && !held}
          waitFor={
            held
              ? 'Wait for the save to finish.'
              : setup.zernio === 'unknown'
                ? 'Wait for Zernio to answer.'
                : keyWorks
                  ? 'Choose an ad account first.'
                  : addZernio
          }
          {...(noAdAccount && !held
            ? {
                onSkip: () => save.mutate({ step: 'connect', outcome: 'no_ad_account' }),
                skipLabel: 'Continue without an ad account',
                waitFor: null,
              }
            : asksRight
              ? { onSkip: next, skipLabel: 'Continue without alerts' }
              : {})}
        >
          <Connections
            setup={setup}
            unread={unread}
            rests={rests}
            onHeld={onHeld}
            guided
            part="connect"
            login={login}
            asksRight={asksRight}
          />
          {asksRight ? <AllowChanges from="setup" size="lg" disabled={busy || pressed} /> : null}
        </StoryStep>
      );
      break;
    }
    case 'brain': {
      // One main button at a time: the form's Build, Continue while Madison builds, then Publish. After a build that ended with nothing to
      // publish, the way on leaves the step undone. None before the state of the build is read: it can have failed.
      const filled = brain.data?.starter === false || build === 'works';
      const unread = !filled && (build === 'reading' || (build === null && Boolean(story.brainRun) && brain.isPending));
      body = (
        <StoryStep
          {...frame}
          text={filled ? text : `${text} You can also do this later on the Brain page.`}
          onContinue={filled ? goOn('brain') : undefined}
          onSkip={filled || unread ? undefined : leave('brain')}
          skipLabel={build === 'files' ? 'Continue without publishing' : 'Skip'}
        >
          <BrainStep setup={setup} onBuild={setBuild} onPublished={goOn('brain')} onModel={() => setAsksModel(true)} />
          <ModelPanel open={asksModel} onClose={closeModel} onReady={closeModel} />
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
      if (waitsFor) {
        body = (
          <StoryStep
            {...frame}
            title="The last step"
            text={null}
            continueLabel={opening ? 'Opening…' : 'Open Madison'}
            onContinue={() => done.mutate()}
            canContinue={!held}
            waitFor="Wait for the save to finish."
          >
            {waitsFor.isPending ? (
              <Skeleton className="h-24 w-full" aria-label="Loading the last step" />
            ) : (
              <RetryCallout onRetry={() => void waitsFor.refetch()}>
                {keys ? 'Madison could not check its alerts.' : 'Madison could not check what it may do in Zernio.'}
              </RetryCallout>
            )}
          </StoryStep>
        );
        break;
      }
      if (hasNoAlerts) {
        body = (
          <StoryStep
            {...frame}
            title="Your alerts are missing"
            text={VIEWS_ONLY}
            busy={busy || held}
            onSkip={() => done.mutate()}
            skipLabel={opening ? 'Opening…' : 'Open Madison'}
          >
            <AllowChanges from="setup" size="lg" disabled={busy || held} />
          </StoryStep>
        );
        break;
      }
      body = (
        <StoryStep
          {...frame}
          text={hasWorkingAdAccount(setup.ads) ? text : 'One thing is still missing.'}
          continueLabel={opening ? 'Opening…' : 'Open Madison'}
          onContinue={() => done.mutate()}
          canContinue={!held}
          waitFor="Wait for the save to finish."
        >
          {hasWorkingAdAccount(setup.ads) ? (
            <NextRunsList nextRuns={setup.nextRuns} first={firstRun && !setup.checked} noModel={setup.modelNone === true} />
          ) : (
            // Nothing runs yet. An ad account is the one thing that can be missing here: with no Zernio, the story shows that step.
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
