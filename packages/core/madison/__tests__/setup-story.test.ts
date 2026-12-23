import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getDb: vi.fn(), readBrain: vi.fn() }));
vi.mock('../../db', () => ({ getDb: h.getDb }));
vi.mock('../brain/read-brain', () => ({ readBrain: h.readBrain }));

import { isSetupComplete, type AdsConnection } from '../setup/contract';
import { readStoryRecord, saveBrainRun, saveStoryOutcome } from '../setup/setup-story';
import { mayFinish, parseStoryRecord, STORY_STEPS, storyOf, type StoryRecord, takesOutcome } from '../setup/story';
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
const record = (outcomes: StoryRecord['outcomes'] = {}): StoryRecord => ({ outcomes, brainRun: null });

describe('storyOf', () => {
  it('has the steps in order, with brain and rules the only optional ones', () => {
    const story = storyOf({ record: record(), live });
    expect(story.steps.map(({ id }) => id)).toEqual(['connect', 'claude', 'brain', 'rules', 'done']);
    expect(story.steps.filter(({ optional }) => optional).map(({ id }) => id)).toEqual(['brain', 'rules']);
  });

  it('waits for the login of the model, on every kind of install', () => {
    const noKey = { ...live, claude: { state: 'needed' } as never };
    const story = storyOf({ record: record({ connect: 'done', claude: 'done', brain: 'skipped', rules: 'done' }), live: noKey });
    expect(story.current).toBe('claude');
    expect(mayFinish(story)).toBe(false);
  });

  it('goes on with a set-up from before: a hosted one with no step for the model goes to it, unless its key works', () => {
    const before = parseStoryRecord({ connect: 'done', brain: 'skipped', rules: 'done', next: 'done' });
    expect(storyOf({ record: before, live }).current).toBe('claude');
  });

  it('opens at a step that Madison needs and that was skipped before', () => {
    const skipped = record({ connect: 'skipped', claude: 'skipped', brain: 'skipped', rules: 'skipped' });
    const none = { ...live, ads: [{ ...chosen, customerId: null, state: 'missing' as const }], claude: { state: 'needed' } as never };
    const story = storyOf({ record: skipped, live: none });
    expect(story.current).toBe('connect');
    expect(story.steps.map(({ id }) => id)).toContain('rules');
    expect(mayFinish(story)).toBe(false);
    expect(storyOf({ record: skipped, live: { ...live, claude: none.claude } }).current).toBe('claude');
    // It works by now: nothing is missing.
    expect(storyOf({ record: skipped, live }).current).toBe('done');
  });

  it('takes a skip only on the brain and the rules, and "no ad account" only on the first step', () => {
    const takes = (outcome: 'done' | 'skipped' | 'no_ad_account') => STORY_STEPS.filter((step) => takesOutcome(step, outcome));
    expect(takes('skipped')).toEqual(['brain', 'rules']);
    expect(takes('no_ad_account')).toEqual(['connect']);
    expect(takes('done')).toEqual([...STORY_STEPS]);
  });

  it('starts at the first step, even when its live state works already: the person may add the other platform', () => {
    expect(storyOf({ record: record(), live }).current).toBe('connect');
  });

  it('resumes at the first step with no outcome, after the done and skipped ones', () => {
    expect(storyOf({ record: record({ connect: 'done', claude: 'done', brain: 'skipped' }), live }).current).toBe('rules');
    // A step after an open one does not move the story past it.
    expect(storyOf({ record: record({ connect: 'done', rules: 'done' }), live }).current).toBe('claude');
  });

  it('is at done when every step before it is finished', () => {
    const all = record({ connect: 'done', claude: 'done', brain: 'done', rules: 'skipped' });
    expect(storyOf({ record: all, live }).current).toBe('done');
  });

  it('goes back to a required step whose live state stopped working', () => {
    const all = record({ connect: 'done', claude: 'done', brain: 'done', rules: 'done' });
    expect(storyOf({ record: all, live: { ...live, zernio: 'wrong_key' } }).current).toBe('connect');
    expect(storyOf({ record: all, live: { ...live, ads: [{ ...chosen, state: 'reconnect' }] } }).current).toBe('connect');
    expect(storyOf({ record: all, live: { ...live, claude: { state: 'needed' } as never } }).current).toBe('claude');
  });

  it('leads a person with no ad account through to the end, and leaves out the rules, which would be empty', () => {
    const none = { ...live, ads: [{ ...chosen, customerId: null, state: 'missing' as const }] };
    const at = (outcomes: StoryRecord['outcomes'], l: Parameters<typeof storyOf>[0]['live'] = none) =>
      storyOf({ record: record(outcomes), live: l });
    expect(at({}).current).toBe('connect');
    const goesOn = at({ connect: 'no_ad_account' });
    expect(goesOn.steps.map(({ id }) => id)).toEqual(['connect', 'claude', 'brain', 'done']);
    expect(goesOn.current).toBe('claude');
    const all = { connect: 'no_ad_account', claude: 'done', brain: 'skipped' } as const;
    expect(at(all).current).toBe('done');
    expect(mayFinish(at(all))).toBe(true);
    // Zernio itself and the model stay needed.
    expect(at(all, { ...none, zernio: 'no_key' }).current).toBe('connect');
    expect(mayFinish(at(all, { ...none, zernio: 'wrong_key' }))).toBe(false);
    expect(mayFinish(at(all, { ...none, claude: { state: 'needed' } as never }))).toBe(false);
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
    expect(ready(live)).toEqual({ connect: true, claude: true, brain: true, rules: true, done: true });
    expect(ready({ ...live, ads: [{ ...chosen, customerId: null, state: 'not_chosen' }] }).connect).toBe(false);
    expect(ready({ ...live, zernio: 'no_key' }).connect).toBe(false);
    // A read with no answer does not stop the person, as on the end of the set-up.
    expect(ready({ ...live, zernio: 'unknown', ads: [{ ...chosen, state: 'unknown' }] }).connect).toBe(true);
    expect(ready({ ...live, claude: null }).claude).toBe(true);
    expect(ready({ ...live, claude: { state: 'needed' } as never }).claude).toBe(false);
  });

  it('asks step 2 for the login of what runs: Codex login on a Codex install, whatever the Claude login', () => {
    const claudeStep = (over: object) => storyOf({ record: record(), live: { ...live, ...over } }).steps.find(({ id }) => id === 'claude')!;
    const noClaude = { claude: { state: 'needed' } as never };
    expect(claudeStep(noClaude).ready).toBe(false);
    expect(claudeStep({ ...noClaude, model: { runtime: 'codex', needed: false, signedIn: true, how: 'settings_key' } }).ready).toBe(true);
    expect(claudeStep({ ...noClaude, model: { runtime: 'codex', needed: true, signedIn: false, how: null } }).ready).toBe(false);
    expect(isSetupComplete({ ...live, ...noClaude, model: { runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' } })).toBe(
      true,
    );
    expect(isSetupComplete({ ...live, model: { runtime: 'codex', needed: true, signedIn: false, how: null } })).toBe(false);
    // A Gemini install: its key decides, not the Claude login.
    expect(claudeStep({ ...noClaude, model: { runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' } }).ready).toBe(true);
    expect(
      isSetupComplete({ ...live, ...noClaude, model: { runtime: 'gemini', needed: false, signedIn: true, how: 'settings_key' } }),
    ).toBe(true);
    expect(isSetupComplete({ ...live, model: { runtime: 'gemini', needed: true, signedIn: false, how: null } })).toBe(false);
  });

  it('passes the brain run on', () => {
    expect(storyOf({ record: { outcomes: {}, brainRun: RUN }, live }).brainRun).toBe(RUN);
  });
});

describe('parseStoryRecord', () => {
  it('keeps only known steps and outcomes', () => {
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
    ).toEqual({ outcomes: { connect: 'skipped', claude: 'done', brain: 'skipped' }, brainRun: RUN });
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
      outcomes: { claude: 'done', brain: 'skipped', rules: 'done' },
      brainRun: null,
    });
    // Its first step waits for its ad accounts, which the adoption starts again; its Continue leads to Done.
    expect(storyOf({ record: adopted, live: { ...live, ads: [{ ...chosen, state: 'not_chosen', customerId: null }] } }).current).toBe(
      'connect',
    );
    expect(storyOf({ record: adopted, live }).current).toBe('connect');
    const pressed = { ...adopted, outcomes: { ...adopted.outcomes, connect: 'done' as const } };
    expect(storyOf({ record: pressed, live }).current).toBe('done');
    // A model key that does not work stops it at step 2.
    expect(storyOf({ record: pressed, live: { ...live, claude: { state: 'needed' } as never } }).current).toBe('claude');
  });

  it('the brain step counts as done once the brain has the company, in any workspace, past steps 1 and 2', async () => {
    const read = async (stored: Record<string, string>, adopted = false) => {
      h.getDb.mockReturnValue(fakeDb({ statements: [], rows: [[[stored]], adopted ? [['a1']] : []] }));
      return (await readStoryRecord()).outcomes;
    };
    h.readBrain.mockResolvedValue({ starter: false });
    const statements: Statement[] = [];
    h.getDb.mockReturnValue(fakeDb({ statements, rows: [[[{ connect: 'done', claude: 'done' }]], [], []] }));
    expect((await readStoryRecord()).outcomes).toEqual({ connect: 'done', claude: 'done', brain: 'done' });
    // Stored once, so the next look does not read the brain again.
    expect(statements[2].values).toContain(JSON.stringify({ brain: 'done' }));
    // Under what is stored: a Skip pressed while this read ran wins.
    expect(normalize(statements[2].text)).toMatch(/do update set "pending_findings" = \$\d+::jsonb \|\| coalesce\(/);
    // An adopted workspace, once its first step is pressed: the story is at Done.
    expect(await read({ connect: 'done' }, true)).toEqual({ connect: 'done', claude: 'done', brain: 'done', rules: 'done' });
    // Not before steps 1 and 2, not while a build of the step runs, and a choice the person stored stays.
    h.readBrain.mockClear();
    expect(await read({ connect: 'done' })).toEqual({ connect: 'done' });
    expect(await read({ connect: 'done', claude: 'done', 'brain-run': RUN })).toEqual({ connect: 'done', claude: 'done' });
    expect(await read({ connect: 'done', claude: 'done', brain: 'skipped' })).toEqual({
      connect: 'done',
      claude: 'done',
      brain: 'skipped',
    });
    expect(h.readBrain).not.toHaveBeenCalled();
    // The starter brain, an empty one or one that is not read: the step is shown.
    h.readBrain.mockResolvedValue({ starter: true });
    expect(await read({ connect: 'done', claude: 'done' })).toEqual({ connect: 'done', claude: 'done' });
    h.readBrain.mockRejectedValue(new Error('the brain store does not answer'));
    expect(await read({ connect: 'done', claude: 'done' }, true)).toEqual({ connect: 'done', claude: 'done', rules: 'done' });
  });

  it('a brain read as filled counts also when its store fails; the next look reads it again', async () => {
    h.readBrain.mockResolvedValue({ starter: false });
    const db = fakeDb({ statements: [], rows: [[[{ connect: 'done', claude: 'done' }]], []] });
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
    expect((await readStoryRecord()).outcomes).toEqual({ connect: 'done', claude: 'done', brain: 'done' });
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
