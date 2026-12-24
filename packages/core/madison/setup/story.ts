// The steps of the first-run page and where a person is in them: pure, for the page and the routes. setup-story.ts stores them.
import { hasModel, hasWorkingAdAccount, type SetupStatus } from './contract';

/**
 * Every step of the first-run page, in order. `connect`: the ad accounts (and the Zernio key). `brain` and `rules` are optional. `done`:
 * the last screen, what Madison does from now on, whose button stores the end of the set-up (setup-done.ts). The model is no step: Madison
 * asks for it where a person first uses it. An outcome of the step `claude`, which older versions had, counts as nothing.
 */
export const STORY_STEPS = ['connect', 'brain', 'rules', 'done'] as const;
export type StoryStepId = (typeof STORY_STEPS)[number];
/** The steps that Madison works without: only these can be skipped. The others need their live state to work. */
const OPTIONAL_STEPS: ReadonlySet<StoryStepId> = new Set(['brain', 'rules']);

/**
 * What a person did on a step: `done` (Continue), `skipped`, on the brain `running` (Continue while Madison builds it: the step is done
 * when its files are published), or on the first one `no_ad_account` (none works, and they have none to choose: the chat and the brain work
 * without one). A `skipped` on a step that Madison needs is from before, and counts as nothing.
 */
export type StoryOutcome = 'done' | 'skipped' | 'running' | 'no_ad_account';

export interface StoryStep {
  id: StoryStepId;
  optional: boolean;
  /** Null until the person pressed Continue or Skip on it. */
  outcome: StoryOutcome | null;
  /** Whether Continue may be pressed: a step that needs a live state has it now. */
  ready: boolean;
  /** Whether the end of the set-up does not wait for this step: it is optional, it is ready, or it goes without an ad account. */
  settled: boolean;
}

/**
 * Where the person is in the set-up, kept in the database, so that a reload or a second window opens the same step. `current` is
 * the first step that is not finished: a step with no outcome, or one that Madison needs and that does not work (any more).
 */
export interface SetupStory {
  steps: StoryStep[];
  current: StoryStepId;
  /** The chat of a brain build from a website that runs or waits for a publish; null when there is none. */
  brainRun: string | null;
}

/** What is stored: the outcome of each step, and the chat of a brain build. */
export interface StoryRecord {
  outcomes: Partial<Record<StoryStepId, StoryOutcome>>;
  brainRun: string | null;
}

/** The row of `madison_state` that holds the story, as `install:setup-done` holds its end. No ad account has this id. */
export const STORY_ROW = 'install:setup-story';
/** The key of the company's website in the stored map, as a person typed it for the brain build. */
export const COMPANY_SITE = 'company-site';
/** The key of the brain build's chat in the stored map, next to the step ids. An empty value is none. */
export const BRAIN_RUN = 'brain-run';
/** The id of a chat session. */
export const CHAT_ID = /^[a-f0-9]{24}$/i;

type Live = Pick<SetupStatus, 'claude' | 'model' | 'zernio' | 'ads'>;

/** Zernio works, or does not answer now: a read with no clear answer stops nobody. */
const zernioWorks = ({ zernio }: Pick<Live, 'zernio'>): boolean => zernio !== 'no_key' && zernio !== 'wrong_key';

/** Whether Continue may be pressed on a step, from the live state. */
function isReady(id: StoryStepId, live: Live): boolean {
  const { ads } = live;
  return id !== 'connect' || (zernioWorks(live) && hasWorkingAdAccount(ads));
}

/** The story from what is stored and the live state. Pure, for the page and for the routes. */
export function storyOf({ record, live }: { record: StoryRecord; live: Live }): SetupStory {
  // Without an ad account that works there is nothing to suggest a rule for: a person who went past the first step gets no empty step.
  const noAds = record.outcomes.connect === 'no_ad_account' && !hasWorkingAdAccount(live.ads);
  // Madison builds the brain from a website with the model. A build that was started keeps its step.
  const builds = hasModel(live) || record.brainRun !== null;
  const ids = STORY_STEPS.filter((id) => !(noAds && id === 'rules') && (builds || id !== 'brain'));
  const steps = ids.map((id) => {
    const optional = OPTIONAL_STEPS.has(id);
    const ready = isReady(id, live);
    return {
      id,
      optional,
      outcome: id === 'done' ? null : (record.outcomes[id] ?? null),
      ready,
      settled: optional || ready || (id === 'connect' && noAds && zernioWorks(live)),
    };
  });
  return { steps, current: firstOpen(steps), brainRun: record.brainRun };
}

/** The first step that is not finished: a step with no outcome, or one that Madison needs and that does not work (any more). */
const firstOpen = (steps: readonly StoryStep[]): StoryStepId =>
  steps.find(({ id, outcome, settled }) => id !== 'done' && (outcome === null || !settled))?.id ?? 'done';

/**
 * The story for a page that went past the place of the brain with no model: a model that comes meanwhile, as in the panel of a new rule, does
 * not take the person back to a step that they never saw. A build that was started has its step.
 */
export function withoutBrainStep(story: SetupStory): SetupStory {
  if (story.brainRun !== null) return story;
  const steps = story.steps.filter(({ id }) => id !== 'brain');
  return { ...story, steps, current: firstOpen(steps) };
}

/**
 * The story for a page that is open while the agent service does not say whether there is a model, as when it starts again: the step of the
 * brain that the page had stays, so nobody is taken off it. `last`: the story of the last clear answer.
 */
export function keepBrainStep(story: SetupStory, last: SetupStory | null): SetupStory {
  const brain = last?.steps.find(({ id }) => id === 'brain');
  if (!brain || story.steps.some(({ id }) => id === 'brain')) return story;
  const [connect, ...rest] = story.steps;
  const open = brain.outcome === null && story.current !== 'connect';
  return { ...story, steps: [connect!, brain, ...rest], current: open ? 'brain' : story.current };
}

/** Whether the set-up may end: Zernio works, and an ad account works or the person went on without one. It never waits for a model. */
export const mayFinish = ({ steps }: Pick<SetupStory, 'steps'>): boolean => steps.every(({ settled }) => settled);

/** Whether a step takes this outcome at all. A `done` on a step that Madison needs also waits for its live state (`ready`). */
export const takesOutcome = (step: StoryStepId, outcome: StoryOutcome): boolean =>
  outcome === 'done' || (outcome === 'skipped' ? OPTIONAL_STEPS.has(step) : outcome === 'running' ? step === 'brain' : step === 'connect');

const isStep = (value: string): value is StoryStepId => (STORY_STEPS as readonly string[]).includes(value);
const isOutcome = (value: string): value is StoryOutcome =>
  value === 'done' || value === 'skipped' || value === 'running' || value === 'no_ad_account';

/** The stored map, read with care: a key or a value that this version does not know is left out. */
export function parseStoryRecord(map: Record<string, string> | null | undefined): StoryRecord {
  const outcomes: StoryRecord['outcomes'] = {};
  for (const [key, value] of Object.entries(map ?? {})) if (isStep(key) && key !== 'done' && isOutcome(value)) outcomes[key] = value;
  const run = map?.[BRAIN_RUN];
  return { outcomes, brainRun: typeof run === 'string' && CHAT_ID.test(run) ? run : null };
}
