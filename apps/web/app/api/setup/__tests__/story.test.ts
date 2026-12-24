import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  readSetup: vi.fn(),
  readStoryRecord: vi.fn(),
  saveStoryOutcome: vi.fn(),
  saveBrainRun: vi.fn(),
  brainOutcome: vi.fn(),
  hasAdAccountToChoose: vi.fn(),
  startFirstChecks: vi.fn(),
  cloud: false,
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@/libs/auth/cloud-staff', async (original) => ({ ...(await original<object>()), isCloudMode: () => h.cloud }));
vi.mock('@madison/core/db/client', async (actual) => ({
  ...(await actual<typeof import('@madison/core/db/client')>()),
  withWorkspace: async (_id: string, run: (db: unknown) => Promise<unknown>) => run({}),
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/members/members')>()),
  roleOf: async () => 'owner',
}));
// withApiErrors opens the member's workspace in the cloud (request-workspace.test.ts tests that); here it only runs the handler.
vi.mock('@madison/core/madison/workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/madison', async () => {
  const story = await import('@madison/core/madison/setup/story');
  return {
    storyOf: story.storyOf,
    takesOutcome: story.takesOutcome,
    hasAdAccountToChoose: h.hasAdAccountToChoose,
    readSetup: h.readSetup,
    readStoryRecord: h.readStoryRecord,
    saveStoryOutcome: h.saveStoryOutcome,
    saveBrainRun: h.saveBrainRun,
    brainOutcome: h.brainOutcome,
    startFirstChecks: h.startFirstChecks,
  };
});
vi.mock('@madison/core/db', () => ({ getDb: vi.fn() }));

import { POST } from '../story/route';

const SITE = 'http://127.0.0.1:3000';
const request = (body: unknown, origin = SITE) =>
  new Request(`${SITE}/api/setup/story`, { method: 'POST', headers: { host: '127.0.0.1:3000', origin }, body: JSON.stringify(body) });
const chosen = { platform: 'google', state: 'connected', customerId: '1234567890', name: null, adAccountName: null, issues: [] };
const live = { claude: { state: 'ok' }, zernio: 'connected', ads: [chosen], agentDown: false };

beforeEach(() => {
  vi.resetAllMocks();
  h.cloud = false;
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
  h.readSetup.mockResolvedValue(live);
  h.brainOutcome.mockResolvedValue('done');
  h.readStoryRecord.mockResolvedValue({ outcomes: { connect: 'done' }, brainRun: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/setup/story', () => {
  it('stores Continue on a step, and answers the story at the next step', async () => {
    const response = await POST(request({ step: 'connect', outcome: 'done' }));
    expect(response.status).toBe(200);
    expect(h.saveStoryOutcome).toHaveBeenCalledExactlyOnceWith('connect', 'done');
    expect((await response.json()).story.current).toBe('brain');
  });

  it('keeps Continue on the brain as what the build is worth: running while Madison builds it', async () => {
    for (const worth of ['running', 'done']) {
      h.brainOutcome.mockResolvedValue(worth);
      expect((await POST(request({ step: 'brain', outcome: 'done' }))).status).toBe(200);
      expect(h.saveStoryOutcome).toHaveBeenLastCalledWith('brain', worth);
    }
    // Only the server says that a build runs.
    expect((await POST(request({ step: 'brain', outcome: 'running' }))).status).toBe(400);
  });

  it('stores a skip on the brain and the rules only, and refuses a step that it does not know', async () => {
    for (const step of ['brain', 'rules']) expect((await POST(request({ step, outcome: 'skipped' }))).status).toBe(200);
    // Not the page alone refuses it, also when the step works.
    const refused = await POST(request({ step: 'connect', outcome: 'skipped' }));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('cannot be skipped');
    for (const step of ['done', 'next']) expect((await POST(request({ step, outcome: 'skipped' }))).status).toBe(400);
    expect(h.saveStoryOutcome.mock.calls).toEqual([
      ['brain', 'skipped'],
      ['rules', 'skipped'],
    ]);
  });

  it('starts the first check in the cloud once the step of the alerts is stored, done or skipped, and at no other step', async () => {
    h.cloud = true;
    for (const step of ['connect', 'brain']) await POST(request({ step, outcome: 'done' }));
    expect(h.startFirstChecks).not.toHaveBeenCalled();
    for (const outcome of ['done', 'skipped']) expect((await POST(request({ step: 'rules', outcome }))).status).toBe(200);
    expect(h.startFirstChecks).toHaveBeenCalledTimes(2);
    h.saveStoryOutcome.mockRejectedValue(new Error('no database'));
    await POST(request({ step: 'rules', outcome: 'done' }));
    h.cloud = false;
    h.saveStoryOutcome.mockResolvedValue(undefined);
    await POST(request({ step: 'rules', outcome: 'done' }));
    expect(h.startFirstChecks).toHaveBeenCalledTimes(2);
  });

  it('goes on without an ad account only for a person who has none to choose', async () => {
    const ads = [{ ...chosen, customerId: null, state: 'not_chosen' }];
    const goOn = (step = 'connect') => POST(request({ step, outcome: 'no_ad_account' }));
    h.readSetup.mockResolvedValue({ ...live, ads });
    h.hasAdAccountToChoose.mockResolvedValue(true);
    const has = await goOn();
    expect(has.status).toBe(409);
    expect((await has.json()).error).toContain('Choose an ad account first');
    h.hasAdAccountToChoose.mockResolvedValue(false);
    for (const zernio of ['no_key', 'wrong_key', 'unknown']) {
      h.readSetup.mockResolvedValue({ ...live, zernio, ads });
      expect((await goOn()).status).toBe(409);
    }
    h.readSetup.mockResolvedValue({ ...live, ads });
    for (const step of ['brain', 'rules']) expect((await goOn(step)).status).toBe(409);
    expect(h.saveStoryOutcome).not.toHaveBeenCalled();
    expect((await goOn()).status).toBe(200);
    expect(h.saveStoryOutcome).toHaveBeenCalledExactlyOnceWith('connect', 'no_ad_account');
  });

  it('refuses Continue on a required step whose live state does not work yet', async () => {
    h.readSetup.mockResolvedValue({ ...live, ads: [{ ...chosen, customerId: null, state: 'not_chosen' }] });
    const connect = await POST(request({ step: 'connect', outcome: 'done' }));
    expect(connect.status).toBe(409);
    expect((await connect.json()).error).toContain('choose an ad account');
    expect(h.saveStoryOutcome).not.toHaveBeenCalled();
    // An optional or a plain step has no live state to wait for.
    expect((await POST(request({ step: 'brain', outcome: 'done' }))).status).toBe(200);
  });

  it('answers the story to an open page of an older version that presses its step of the model, and stores nothing', async () => {
    h.readSetup.mockResolvedValue({ ...live, claude: { state: 'needed' } });
    for (const outcome of ['done', 'skipped']) {
      const response = await POST(request({ step: 'claude', outcome }));
      expect(response.status).toBe(200);
      const { story } = await response.json();
      expect([story.current, story.steps.map(({ id }: { id: string }) => id)]).toEqual(['rules', ['connect', 'rules', 'done']]);
    }
    expect(h.saveStoryOutcome).not.toHaveBeenCalled();
    expect(h.saveBrainRun).not.toHaveBeenCalled();
  });

  it('refuses the done step, an unknown step or outcome, and a body that is not one of the two', async () => {
    for (const body of [
      { step: 'done', outcome: 'done' },
      { step: 'other', outcome: 'done' },
      { step: 'brain', outcome: 'later' },
      {},
      { brainRun: 'x' },
    ])
      expect((await POST(request(body))).status).toBe(400);
    expect(h.saveStoryOutcome).not.toHaveBeenCalled();
    expect(h.saveBrainRun).not.toHaveBeenCalled();
  });

  it('asks Zernio for the first step only, and never waits for a model', async () => {
    await POST(request({ step: 'connect', outcome: 'done' }));
    // What a read with no question to Zernio answers.
    h.readSetup.mockResolvedValue({ ...live, zernio: 'unknown', ads: [{ ...chosen, state: 'unknown' }] });
    for (const step of ['brain', 'rules']) expect((await POST(request({ step, outcome: 'done' }))).status).toBe(200);
    await POST(request({ brainRun: null }));
    expect(h.readSetup.mock.calls.map(([, how]) => how)).toEqual(['states', 'nothing', 'nothing', 'nothing']);
    h.readSetup.mockResolvedValue({ ...live, zernio: 'unknown', claude: { state: 'needed' } });
    // A brain that was built keeps its step when the model stops: Continue goes on.
    for (const step of ['brain', 'rules']) expect((await POST(request({ step, outcome: 'done' }))).status).toBe(200);
  });

  it('keeps a person on the first step who stored a later one without it', async () => {
    h.readStoryRecord.mockResolvedValue({ outcomes: { brain: 'done', rules: 'done' }, brainRun: null });
    h.readSetup.mockResolvedValue({ ...live, zernio: 'unknown', ads: [{ ...chosen, customerId: null, state: 'unknown' }] });
    const response = await POST(request({ step: 'rules', outcome: 'done' }));
    expect((await response.json()).story.current).toBe('connect');
  });

  it('forgets the chat of a brain build', async () => {
    expect((await POST(request({ brainRun: null }))).status).toBe(200);
    expect(h.saveBrainRun).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('forgets only the build that the person looked at, and not one that another window started since', async () => {
    const [seen, newer] = ['a'.repeat(24), 'b'.repeat(24)];
    h.readStoryRecord.mockResolvedValue({ outcomes: { connect: 'done' }, brainRun: newer });
    const response = await POST(request({ brainRun: null, was: seen }));
    expect((await response.json()).story.brainRun).toBe(newer);
    expect(h.saveBrainRun).not.toHaveBeenCalled();
    await POST(request({ brainRun: null, was: newer }));
    expect(h.saveBrainRun).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('is for a page of this app, a logged-in person and a self-hosted install only', async () => {
    expect((await POST(request({ step: 'rules', outcome: 'done' }, 'https://evil.example'))).status).toBe(403);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await POST(request({ step: 'rules', outcome: 'done' }))).status).toBe(401);
    h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
    vi.stubEnv('MADISON_AUTH', '');
    expect((await POST(request({ step: 'rules', outcome: 'done' }))).status).toBe(404);
    expect(h.saveStoryOutcome).not.toHaveBeenCalled();
  });
});
