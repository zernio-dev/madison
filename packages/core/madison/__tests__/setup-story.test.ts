import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getDb: vi.fn(), readBrain: vi.fn() }));
vi.mock('../../db', () => ({ getDb: h.getDb }));
vi.mock('../brain/read-brain', () => ({ readBrain: h.readBrain }));

import { isSetupComplete, type AdsConnection } from '../setup/contract';
import {
  brainImported,
  brainOutcome,
  brainPublished,
  readStoryRecord,
  replaceBrainRun,
  saveBrainRun,
  saveStoryOutcome,
} from '../setup/setup-story';
import {
  keepBrainStep,
  mayFinish,
  parseStoryRecord,
  STORY_STEPS,
  storyOf,
  type StoryRecord,
  takesOutcome,
  withoutBrainStep,
} from '../setup/story';
import { fakeDb, normalize, type Statement } from './fake-db';

const RUN = 'a'.repeat(24);
const chosen: AdsConnection = {
  platform: 'google',
  state: 'connected',
  customerId: '1234567890',
  name: 'Shop',
  adAccountName: null,
  issues: [],
};
const live = {
  claude: { state: 'ok' } as never,
  zernio: 'connected' as const,
  ads: [chosen, { ...chosen, platform: 'meta' as const, state: 'missing' as const, customerId: null }],
};
const noModel = { ...live, claude: { state: 'needed', kind: null } as never };
const record = (outcomes: StoryRecord['outcomes'] = {}): StoryRecord => ({ outcomes, brainRun: null });
const idsOf = ({ steps }: Pick<ReturnType<typeof storyOf>, 'steps'>) => steps.map(({ id }) => id);

describe('storyOf', () => {
  it('has the steps in order, with brain and rules the only optional ones', () => {
    const story = storyOf({ record: record(), live });
    expect(story.steps.map(({ id }) => id)).toEqual(['connect', 'brain', 'rules', 'done']);
    expect(story.steps.filter(({ optional }) => optional).map(({ id }) => id)).toEqual(['brain', 'rules']);
  });

  it('never waits for a model, and has no step of the brain without one', () => {
    const story = storyOf({ record: record(), live: noModel });
    expect(idsOf(story)).toEqual(['connect', 'rules', 'done']);
    const past = storyOf({ record: record({ connect: 'done', rules: 'done' }), live: noModel });
    expect(past.current).toBe('done');
    expect(mayFinish(past)).toBe(true);
    // The agent service does not say: no step that needs the model.
    expect(idsOf(storyOf({ record: record(), live: { ...live, claude: null } }))).toEqual(['connect', 'rules', 'done']);
    // A build that was started keeps its step.
    expect(idsOf(storyOf({ record: { outcomes: {}, brainRun: RUN }, live: noModel }))).toContain('brain');
  });

  it('takes a person who stopped at the step of the model, of an older version, to what is open after it', () => {
    const at = (stored: Record<string, string>, l: Parameters<typeof storyOf>[0]['live'] = noModel) =>
      storyOf({ record: parseStoryRecord(stored), live: l }).current;
    expect(at({ connect: 'done' })).toBe('rules');
    expect(at({ connect: 'no_ad_account' }, { ...noModel, ads: [] })).toBe('done');
    expect(at({ connect: 'done', claude: 'skipped', brain: 'skipped', rules: 'done' })).toBe('done');
    expect(at({ connect: 'done', claude: 'done' }, live)).toBe('brain');
  });

  it('opens at a step that Madison needs and that was skipped before', () => {
    const skipped = record({ connect: 'skipped', brain: 'skipped', rules: 'skipped' });
    const none = { ...live, ads: [{ ...chosen, customerId: null, state: 'missing' as const }] };
    const story = storyOf({ record: skipped, live: none });
    expect(story.current).toBe('connect');
    expect(story.steps.map(({ id }) => id)).toContain('rules');
    expect(mayFinish(story)).toBe(false);
    // It works by now: nothing is missing.
    expect(storyOf({ record: skipped, live }).current).toBe('done');
  });

  it('takes a skip only on the brain and the rules, and "no ad account" only on the first step', () => {
    const takes = (outcome: 'done' | 'skipped' | 'running' | 'no_ad_account') => STORY_STEPS.filter((step) => takesOutcome(step, outcome));
    expect(takes('skipped')).toEqual(['brain', 'rules']);
    expect(takes('running')).toEqual(['brain']);
    expect(takes('no_ad_account')).toEqual(['connect']);
    expect(takes('done')).toEqual([...STORY_STEPS]);
  });

  it('starts at the first step, even when its live state works already: the person may add the other platform', () => {
    expect(storyOf({ record: record(), live }).current).toBe('connect');
  });

  it('resumes at the first step with no outcome, after the done and skipped ones', () => {
    expect(storyOf({ record: record({ connect: 'done', brain: 'skipped' }), live }).current).toBe('rules');
    // A step after an open one does not move the story past it.
    expect(storyOf({ record: record({ connect: 'done', rules: 'done' }), live }).current).toBe('brain');
  });

  it('is at done when every step before it is finished', () => {
    const all = record({ connect: 'done', brain: 'done', rules: 'skipped' });
    expect(storyOf({ record: all, live }).current).toBe('done');
  });

  it('goes back to a required step whose live state stopped working', () => {
    const all = record({ connect: 'done', brain: 'done', rules: 'done' });
    expect(storyOf({ record: all, live: { ...live, zernio: 'wrong_key' } }).current).toBe('connect');
    expect(storyOf({ record: all, live: { ...live, ads: [{ ...chosen, state: 'reconnect' }] } }).current).toBe('connect');
  });

  it('leads a person with no ad account through to the end, and leaves out the rules, which would be empty', () => {
    const none = { ...live, ads: [{ ...chosen, customerId: null, state: 'missing' as const }] };
    const at = (outcomes: StoryRecord['outcomes'], l: Parameters<typeof storyOf>[0]['live'] = none) =>
      storyOf({ record: record(outcomes), live: l });
    expect(at({}).current).toBe('connect');
    const goesOn = at({ connect: 'no_ad_account' });
    expect(goesOn.steps.map(({ id }) => id)).toEqual(['connect', 'brain', 'done']);
    expect(goesOn.current).toBe('brain');
    const all = { connect: 'no_ad_account', brain: 'skipped' } as const;
    expect(at(all).current).toBe('done');
    expect(mayFinish(at(all))).toBe(true);
    // Zernio itself stays needed.
    expect(at(all, { ...none, zernio: 'no_key' }).current).toBe('connect');
    expect(mayFinish(at(all, { ...none, zernio: 'wrong_key' }))).toBe(false);
    // They choose an ad account later: the rules are there again.
    expect(at(all, live).current).toBe('rules');
    // Their only one stopped working: they went on without it, and nothing holds them. With a Continue on the step it is asked again.
    const broken = { ...live, ads: [{ ...chosen, state: 'reconnect' as const }] };
    expect(at(all, broken).current).toBe('done');
    expect(mayFinish(at(all, broken))).toBe(true);
    expect(at({ ...all, connect: 'done' }, broken).current).toBe('connect');
    expect(mayFinish(at({ ...all, connect: 'done' }, broken))).toBe(false);
  });

  it('says which steps may be continued', () => {
    const ready = (l: Parameters<typeof storyOf>[0]['live']) =>
      Object.fromEntries(storyOf({ record: record(), live: l }).steps.map(({ id, ready }) => [id, ready]));
    expect(ready(live)).toEqual({ connect: true, brain: true, rules: true, done: true });
    expect(ready({ ...live, ads: [{ ...chosen, customerId: null, state: 'not_chosen' }] }).connect).toBe(false);
    expect(ready({ ...live, zernio: 'no_key' }).connect).toBe(false);
    // A read with no answer does not stop the person, as on the end of the set-up.
    expect(ready({ ...live, zernio: 'unknown', ads: [{ ...chosen, state: 'unknown' }] }).connect).toBe(true);
  });

  it('has the brain for the model of what runs: a Codex or Gemini login counts, whatever the Claude login', () => {
    const builds = (model: object, claude: object = { state: 'needed' }) =>
      idsOf(storyOf({ record: record(), live: { ...live, claude: claude as never, model: model as never } })).includes('brain');
    expect(builds({ runtime: 'codex', needed: false, signedIn: true, how: 'settings_key' })).toBe(true);
    expect(builds({ runtime: 'codex', needed: true, signedIn: false, how: null }, { state: 'ok' })).toBe(false);
    expect(builds({ runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' })).toBe(true);
    // Not said is not a clear yes.
    expect(builds({ runtime: 'gemini', needed: false, signedIn: false, how: null }, { state: 'ok' })).toBe(false);
    expect(builds({ runtime: 'claude', needed: false }, { state: 'unknown' })).toBe(false);
  });

  it('keeps the step of the brain of an open page while the agent service does not say', () => {
    const unknown = { ...live, claude: null };
    const last = storyOf({ record: record({ connect: 'done' }), live });
    expect(last.current).toBe('brain');
    const now = storyOf({ record: record({ connect: 'done' }), live: unknown });
    expect(now.current).toBe('rules');
    const kept = keepBrainStep(now, last);
    expect(idsOf(kept)).toEqual(['connect', 'brain', 'rules', 'done']);
    expect(kept.current).toBe('brain');
    // Skipped already: it stays among the steps, and the person stays where they are.
    const past = storyOf({ record: record({ connect: 'done', brain: 'skipped' }), live });
    expect(keepBrainStep(now, past).current).toBe('rules');
    expect(keepBrainStep(now, null)).toBe(now);
    // A first step that broke comes first.
    const broken = storyOf({ record: record({ connect: 'done' }), live: { ...unknown, zernio: 'wrong_key' } });
    expect(keepBrainStep(broken, last).current).toBe('connect');
  });

  it('gives a page that went past the brain no step back to it when a model comes', () => {
    const now = withoutBrainStep(storyOf({ record: record({ connect: 'done' }), live }));
    expect(idsOf(now)).toEqual(['connect', 'rules', 'done']);
    expect(now.current).toBe('rules');
    const building = storyOf({ record: { outcomes: { connect: 'done' }, brainRun: RUN }, live });
    expect(withoutBrainStep(building)).toBe(building);
  });

  it('knows a whole set-up only with the login of what runs', () => {
    const noClaude = { claude: { state: 'needed' } as never };
    const complete = (over: object) => isSetupComplete({ ...live, ...over });
    expect(complete({ ...noClaude, model: { runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' } })).toBe(true);
    expect(complete({ model: { runtime: 'codex', needed: true, signedIn: false, how: null } })).toBe(false);
    expect(complete({ ...noClaude, model: { runtime: 'gemini', needed: false, signedIn: true, how: 'settings_key' } })).toBe(true);
    expect(complete({ model: { runtime: 'gemini', needed: true, signedIn: false, how: null } })).toBe(false);
  });

  it('passes the brain run on', () => {
    expect(storyOf({ record: { outcomes: {}, brainRun: RUN }, live }).brainRun).toBe(RUN);
  });
});

describe('parseStoryRecord', () => {
  it('keeps only known steps and outcomes: the step of the model, of an older version, counts as nothing', () => {
    expect(
      parseStoryRecord({
        connect: 'skipped',
        claude: 'done',
        brain: 'skipped',
        done: 'done',
        other: 'done',
        rules: 'later',
        'brain-run': RUN,
      }),
    ).toEqual({ outcomes: { connect: 'skipped', brain: 'skipped' }, brainRun: RUN });
  });

  it('reads an empty or a strange brain run as none', () => {
    expect(parseStoryRecord({ 'brain-run': '' }).brainRun).toBeNull();
    expect(parseStoryRecord({ 'brain-run': '../x' }).brainRun).toBeNull();
    expect(parseStoryRecord(null)).toEqual({ outcomes: {}, brainRun: null });
  });
});

describe('the stored row', () => {
  let statements: Statement[];
  beforeEach(() => {
    statements = [];
  });

  it('reads the row of the story', async () => {
    h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[{ connect: 'done', 'brain-run': RUN }]], []] }));
    expect(await readStoryRecord()).toEqual({ outcomes: { connect: 'done' }, brainRun: RUN });
    expect(statements[0].values).toContain('install:setup-story');
    expect(statements[1].values).toContain('workspace.adopted');
  });

  it('an adopted workspace has gone through every step after the first but the brain; what it stored stays', async () => {
    h.readBrain.mockResolvedValue({ starter: true });
    h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[{ brain: 'skipped' }]], [['a1']]] }));
    const adopted = await readStoryRecord();
    expect(adopted).toEqual({
      outcomes: { brain: 'skipped', rules: 'done' },
      brainRun: null,
    });
    // Its first step waits for its ad accounts, which the adoption starts again; its Continue leads to Done.
    expect(storyOf({ record: adopted, live: { ...live, ads: [{ ...chosen, state: 'not_chosen', customerId: null }] } }).current).toBe(
      'connect',
    );
    expect(storyOf({ record: adopted, live }).current).toBe('connect');
    const pressed = { ...adopted, outcomes: { ...adopted.outcomes, connect: 'done' as const } };
    expect(storyOf({ record: pressed, live }).current).toBe('done');
    expect(storyOf({ record: pressed, live: noModel }).current).toBe('done');
  });

  it('the brain step counts as done once the brain has the company, in any workspace, past the first step', async () => {
    const read = async (stored: Record<string, string>, adopted = false) => {
      h.getDb.mockReturnValue(fakeDb({ statements: [], rows: [[[stored]], adopted ? [['a1']] : []] }));
      return (await readStoryRecord()).outcomes;
    };
    h.readBrain.mockResolvedValue({ starter: false });
    const statements: Statement[] = [];
    h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[{ connect: 'done' }]], [], []] }));
    expect((await readStoryRecord()).outcomes).toEqual({ connect: 'done', brain: 'done' });
    // Stored once, so the next look does not read the brain again.
    expect(statements[2].values).toContain(JSON.stringify({ brain: 'done' }));
    // Under what is stored: a Skip pressed while this read ran wins.
    expect(normalize(statements[2].text)).toMatch(/do update set "pending_findings" = \$\d+::jsonb \|\| coalesce\(/);
    // An adopted workspace, once its first step is pressed: the story is at Done.
    expect(await read({ connect: 'done' }, true)).toEqual({ connect: 'done', brain: 'done', rules: 'done' });
    // Not before the first step, not while a build of the step runs, and a choice the person stored stays.
    h.readBrain.mockClear();
    expect(await read({ claude: 'done' })).toEqual({});
    expect(await read({ connect: 'done', 'brain-run': RUN })).toEqual({ connect: 'done' });
    expect(await read({ connect: 'done', brain: 'skipped' })).toEqual({ connect: 'done', brain: 'skipped' });
    expect(h.readBrain).not.toHaveBeenCalled();
    // The starter brain, an empty one or one that is not read: the step is shown.
    h.readBrain.mockResolvedValue({ starter: true });
    expect(await read({ connect: 'done' })).toEqual({ connect: 'done' });
    h.readBrain.mockRejectedValue(new Error('the brain store does not answer'));
    expect(await read({ connect: 'done' }, true)).toEqual({ connect: 'done', rules: 'done' });
  });

  it('a brain read as filled counts also when its store fails; the next look reads it again', async () => {
    h.readBrain.mockResolvedValue({ starter: false });
    const db = fakeDb({ statements: [], rows: [[[{ connect: 'done' }]], []] });
    h.getDb.mockReturnValue(
      new Proxy(db, {
        get: (target, key) =>
          key === 'insert'
            ? () => {
                throw new Error('the database refuses the write');
              }
            : Reflect.get(target, key),
      }),
    );
    expect((await readStoryRecord()).outcomes).toEqual({ connect: 'done', brain: 'done' });
  });

  it('adds an outcome to the map in one statement, which keeps the other keys', async () => {
    h.getDb.mockReturnValue(fakeDb({ statements }));
    await saveStoryOutcome('brain', 'skipped');
    const text = normalize(statements[0].text);
    expect(text).toMatch(
      /^insert into "madison_state" .* on conflict \("workspace_id","customer_id"\) do update set "pending_findings" = coalesce\(/,
    );
    expect(text).toContain('|| $');
    expect(statements[0].values).toContain('install:setup-story');
    expect(statements[0].values).toContain(JSON.stringify({ brain: 'skipped' }));
  });

  it('is done with the brain only when the company is in it; while a build works or waits for a publish it is running', async () => {
    const stored = (map: Record<string, string>) => h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[map]], []] }));
    const unread = async () => Promise.reject(new Error('no answer'));
    for (const [starter, run, outcome, brokeOff] of [
      [true, RUN, 'running', async () => false],
      [false, RUN, 'done', async () => false],
      // A person published a part of a build that failed, or nobody can say how it ended.
      [false, RUN, 'running', async (id: string) => id === RUN],
      [false, RUN, 'running', unread],
      // A page that did not see that the build was started over: nothing is in the brain.
      [true, '', 'running', unread],
      [false, '', 'done', unread],
    ] as const) {
      statements.length = 0;
      stored({ connect: 'done', brain: 'skipped', 'brain-run': run });
      h.readBrain.mockResolvedValue({ starter });
      expect(await brainOutcome(brokeOff)).toBe(outcome);
    }
    // A reload has the person after the step, and the build stays.
    const reloaded = storyOf({ record: parseStoryRecord({ connect: 'done', brain: 'running', 'brain-run': RUN }), live });
    expect([reloaded.current, reloaded.brainRun, reloaded.steps[1]!.outcome]).toEqual(['rules', RUN, 'running']);
  });

  it('a publish of a part, after the step was skipped, says again that the rest is missing', async () => {
    for (const [broke, saved] of [
      [true, true],
      [false, false],
    ]) {
      statements.length = 0;
      const map = { connect: 'done', brain: 'skipped', 'brain-run': RUN };
      h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[map]], [], [[map]], []] }));
      h.readBrain.mockResolvedValue({ starter: false });
      await brainPublished(RUN, async () => broke!);
      expect(statements.some(({ values }) => values.includes(JSON.stringify({ brain: 'running' })))).toBe(saved);
    }
  });

  it('a publish of the build makes a running step done, and no other one', async () => {
    const noted = async (map: Record<string, string>, starter = false, chat = RUN, broke = false) => {
      statements.length = 0;
      h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[map]], [], [[map]], []] }));
      h.readBrain.mockResolvedValue({ starter });
      await brainPublished(chat, async () => broke);
      return statements.some(({ values }) => values.includes(JSON.stringify({ brain: 'done' })));
    };
    const running = { connect: 'done', brain: 'running', 'brain-run': RUN };
    expect(await noted(running)).toBe(true);
    expect(await noted(running, true)).toBe(false);
    expect(await noted(running, false, 'b'.repeat(24))).toBe(false);
    expect(await noted({ ...running, brain: 'skipped' })).toBe(false);
    // A part of a build that broke off: the rest is missing.
    expect(await noted(running, false, RUN, true)).toBe(false);
    // An import fills the brain, whatever became of a build before it. With no build, a skipped step stays skipped.
    for (const [brain, run, done] of [
      ['running', RUN, true],
      ['skipped', RUN, true],
      ['skipped', undefined, false],
    ]) {
      statements.length = 0;
      const map = { connect: 'done', brain, ...(run ? { 'brain-run': run } : {}) };
      h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[map]], []] }));
      await brainImported();
      expect(statements.some(({ values }) => values.includes(JSON.stringify({ brain: 'done' })))).toBe(done);
    }
  });

  it('puts a new chat in the place of the old one only while that one is kept', async () => {
    const next = 'b'.repeat(24);
    h.getDb.mockReturnValue(fakeDb({ statements, rows: [[['install:setup-story']]] }));
    expect(await replaceBrainRun(RUN, next)).toBe(next);
    expect(normalize(statements[0]!.text)).toMatch(/^update "madison_state" set .* ->> \$\d+ = \$\d+/);
    expect(statements[0]!.values).toEqual(expect.arrayContaining([JSON.stringify({ 'brain-run': next }), 'install:setup-story', RUN]));
    statements.length = 0;
    h.getDb.mockReturnValue(fakeDb({ statements, rows: [[], [[{ connect: 'done', brain: 'skipped', 'brain-run': 'c'.repeat(24) }]], []] }));
    expect(await replaceBrainRun(RUN, next)).toBe('c'.repeat(24));
    await expect(replaceBrainRun(RUN, 'nope')).rejects.toThrow('Not the id');
  });

  it('refuses the done step', async () => {
    h.getDb.mockReturnValue(fakeDb({ statements }));
    await expect(saveStoryOutcome('done', 'done')).rejects.toThrow('markSetupDone');
    expect(statements).toHaveLength(0);
  });

  it('keeps and forgets the brain run', async () => {
    h.getDb.mockReturnValue(fakeDb({ statements }));
    await saveBrainRun(RUN);
    await saveBrainRun(null);
    expect(statements[0].values).toContain(JSON.stringify({ 'brain-run': RUN }));
    expect(statements[1].values).toContain(JSON.stringify({ 'brain-run': '' }));
    // The website that the person typed stays after the run.
    await saveBrainRun(RUN, 'https://example.com/');
    expect(statements[2].values).toContain(JSON.stringify({ 'brain-run': RUN, 'company-site': 'https://example.com/' }));
    await expect(saveBrainRun('nope')).rejects.toThrow('Not the id');
  });
});
