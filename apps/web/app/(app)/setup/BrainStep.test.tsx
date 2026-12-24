// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupAnswer } from '@madison/core/madison';

import { MADISON_QUERY_KEY } from '../paged-list';
import { BrainStep } from './BrainStep';
import { zipFolder } from '../brain/folder-zip';

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const SESSION = '652f1c2e9b1e8a0012345678';
const fetchMock = vi.fn<typeof fetch>();
let starter: boolean;
let runStatus: string;
/** A Publish of the set on screen. */
const SEEN_SET = { decision: 'approve', seen: { version: 'm1', files: {} } };
/** The brain files the run staged, as the Brain step's route gives them. */
let staged: { path: string; status: string; additions: number; deletions: number; diff: string }[];
let decisions: unknown[];
/** The refusal of the next publish without `seen`: a file changed in the brain meanwhile. */
let conflict: { version: string; files: object[] } | null;
let started: unknown[];
let stories: unknown[];
/** What the run said last. */
let end: { text: string; error: boolean; failed?: boolean; stopped?: boolean } | null;
/** What "Try again" answers: the chat of the run, or a refusal. */
let again: () => Response;
let agains: number;
/** The key and the model that the form saved, in order. */
const onBuild = vi.fn();
const onPublished = vi.fn();
const onModel = vi.fn();

const setup = (over: Partial<SetupAnswer> = {}): SetupAnswer => ({
  claude: { state: 'ok', setup: 'docker', kind: 'api_key', setting: 'ANTHROPIC_API_KEY' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [],
  complete: true,
  attention: false,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: { name: 'Dani Bikes', asksName: false },
  earlierData: null,
  story: null,
  nextRuns: null,
  ...over,
});
/** The answer of the server with a website run that it keeps. */
const withRun = () => setup({ story: { steps: [], current: 'brain', brainRun: SESSION } });
const open = (answer = setup(), client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <BrainStep setup={answer} onBuild={onBuild} onPublished={onPublished} onModel={onModel} />
    </QueryClientProvider>,
  );
/** The body of the step: the choice of Import or a website. */
const step = async () => (await screen.findByRole('radiogroup', { name: 'How to fill the brain' })).parentElement!;

beforeEach(() => {
  starter = true;
  runStatus = 'running';
  staged = [];
  decisions = [];
  conflict = null;
  started = [];
  stories = [];
  end = null;
  sessionStorage.clear();
  onBuild.mockReset();
  onPublished.mockReset();
  agains = 0;
  again = () => Response.json({ sessionId: SESSION });
  onModel.mockReset();
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === '/api/brain') return Response.json({ starter, nodes: [], edges: [] });
    if (url === '/api/setup/brain') {
      started.push(JSON.parse(String(init?.body)));
      return Response.json({ sessionId: SESSION }, { status: 201 });
    }
    if (url === '/api/setup/story') {
      stories.push(JSON.parse(String(init?.body)));
      return Response.json({ story: { steps: [], current: 'brain', brainRun: null } });
    }
    if (url === `/api/chat/sessions/${SESSION}/interrupt`) return Response.json({ ok: true });
    if (url === `/api/setup/brain/${SESSION}` && init?.method === 'POST') {
      agains += 1;
      return again();
    }
    if (url === `/api/setup/brain/${SESSION}`) return Response.json({ status: runStatus, staged, version: 'm1', end });
    if (url === `/api/chat/sessions/${SESSION}/staged`) {
      const decision = JSON.parse(String(init?.body)) as { seen: { files: object } };
      decisions.push(decision);
      if (conflict && Object.keys(decision.seen.files).length === 0)
        return Response.json({ error: 'changed', details: { conflict } }, { status: 409 });
      // The publish makes the brain the company's: no longer the example.
      starter = false;
      return Response.json({ ok: true });
    }
    return Response.json({ error: `no ${url}` }, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Brain step of the set-up', () => {
  it('starts on the website, offers Import (a zip or a folder), and has no Skip of its own: the frame has it', async () => {
    open();
    const body = await step();
    expect(within(body).getByRole('radio', { name: 'From a website' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(body).getByRole('radio', { name: 'Import' }));
    expect(within(body).getByRole('button', { name: /Choose a zip/ })).toBeTruthy();
    expect(within(body).getByRole('button', { name: /Choose a folder/ })).toBeTruthy();
    const folder = within(body).getByLabelText('Folder of a brain to import');
    expect(folder.hasAttribute('webkitdirectory')).toBe(true);
    expect((within(body).getByLabelText('Zip of a brain to import') as HTMLInputElement).accept).toContain('.zip');
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
  });

  it('in the cloud, checks a zip with very many files first, as the Brain page does; self-hosted sends it as it is', async () => {
    const files = Array.from({ length: 1001 }, (_, i) => ({ path: `knowledge/n${i}.md`, data: new TextEncoder().encode(`${i}`) }));
    const bytes = await zipFolder(files).arrayBuffer();
    for (const [cloud, first] of [
      [true, 'check'],
      [undefined, 'preview'],
    ] as const) {
      open(setup({ cloud }));
      const shown = within(await step());
      fireEvent.click(shown.getByRole('radio', { name: 'Import' }));
      fireEvent.change(shown.getByLabelText('Zip of a brain to import'), {
        target: { files: [new File([bytes], 'a.zip')] },
      });
      const imports = () => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('/api/brain/import'));
      await waitFor(() => expect(imports()[0]).toBe(`/api/brain/import?mode=${first}`));
      cleanup();
      fetchMock.mockClear();
    }
  });

  it('builds from a website: the company name is the brand, and the run shows its state and its chat', async () => {
    open();
    fireEvent.click(within(await step()).getByRole('radio', { name: 'From a website' }));
    expect((screen.getByLabelText('Brand name') as HTMLInputElement).value).toBe('Dani Bikes');
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'danibikes.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build my brain' }));
    expect(await screen.findByText('Madison is building your brain.')).toBeTruthy();
    expect(started).toEqual([{ brand: 'Dani Bikes', website: 'danibikes.com' }]);
    expect(screen.getByRole('link', { name: 'Open the chat' }).getAttribute('href')).toBe(`/chat?conversation=${SESSION}`);
    // The server keeps the run (the route of the build stores it): this page sends nothing more.
    expect(stories).toEqual([]);
  });

  it('shows a file that changed in the brain meanwhile, and publishes over the version the person saw', async () => {
    runStatus = 'idle';
    staged = [{ path: 'CLAUDE.md', status: 'modified', additions: 1, deletions: 1, diff: '' }];
    const diff = '--- a/CLAUDE.md\n+++ b/CLAUDE.md\n@@ -1,1 +1,1 @@\n-theirs\n+mine';
    conflict = { version: 'm1', files: [{ ...staged[0], diff, now: 'e2', whole: true }] };
    open(withRun());
    fireEvent.click(await screen.findByRole('button', { name: 'Publish to the brain' }));
    const changed = await screen.findByRole('list', { name: 'Files that changed in the brain' });
    expect(changed.textContent).toContain('theirs');
    expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publish my version' }));
    expect(screen.getByRole('button', { name: 'Publishing…' })).toBeTruthy();
    await vi.waitFor(() =>
      expect(decisions).toEqual([SEEN_SET, { decision: 'approve', seen: { version: 'm1', files: { 'CLAUDE.md': 'e2' } } }]),
    );
  });

  it('opens the text of a file before the person publishes it', async () => {
    runStatus = 'idle';
    const diff = '--- /dev/null\n+++ b/CLAUDE.md\n@@ -0,0 +1 @@\n+Acme sells bikes\n';
    staged = [{ path: 'CLAUDE.md', status: 'added', additions: 1, deletions: 0, diff }];
    open(withRun());
    const list = within(await screen.findByRole('list', { name: 'Brain files to publish' }));
    expect(list.queryByText('Acme sells bikes')).toBeNull();
    fireEvent.click(list.getByRole('button', { name: /CLAUDE\.md/ }));
    expect(list.getByText('Acme sells bikes')).toBeTruthy();
  });

  it('shows the files the run wrote, and publishes them here in one click: the step is then done', async () => {
    runStatus = 'idle';
    staged = [
      { path: 'CLAUDE.md', status: 'modified', additions: 3, deletions: 1, diff: '' },
      { path: 'knowledge/business/company.md', status: 'added', additions: 20, deletions: 0, diff: '' },
    ];
    // What the Brain page read before, in the same visit.
    const client = new QueryClient();
    const read = [['brain', 'page'], ['brain-file', 'text', 'CLAUDE.md'], ['company-tree'], ['brain-storage']].map((key) => [
      ...MADISON_QUERY_KEY,
      ...key,
    ]);
    for (const queryKey of read) client.setQueryData(queryKey, {});
    open(withRun(), client);
    expect(await screen.findByText('Madison wrote 2 brain files. Publish them to use them.')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Brain files to publish' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['CLAUDE.mdchanged', 'knowledge/business/company.mdnew']);
    const reads = fetchMock.mock.calls.filter(([input]) => input === '/api/brain').length;
    fireEvent.click(screen.getByRole('button', { name: 'Publish to the brain' }));
    expect(onBuild).toHaveBeenLastCalledWith('files');
    await vi.waitFor(() => expect(decisions).toEqual([SEEN_SET]));
    // The set-up goes on by itself: no second press.
    await vi.waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    // The brain is read again: it is no longer the example, so the step is done.
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => input === '/api/brain').length).toBeGreaterThan(reads));
    expect(read.map((queryKey) => client.getQueryState(queryKey)?.isInvalidated)).toEqual([true, true, true, true]);
  });

  it('a slow read of the brain after a publish ends the wait: the poll of the run does not start it again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    runStatus = 'idle';
    staged = [{ path: 'knowledge/a.md', status: 'added', additions: 1, deletions: 0, diff: '' }];
    open(withRun());
    const publish = await screen.findByRole('button', { name: 'Publish to the brain' });
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/brain') await new Promise((resolve) => setTimeout(resolve, 15_000));
      const answer = await usual(input, init);
      return String(input) === '/api/brain' ? Response.json({ starter: true, nodes: [], edges: [] }) : answer;
    });
    fireEvent.click(publish);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(screen.getByRole('button', { name: 'Publishing…' })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(screen.queryByRole('button', { name: 'Publishing…' })).toBeNull();
    expect(decisions).toEqual([SEEN_SET]);
  });

  it('a publish with no answer is not called failed, and the page looks again', async () => {
    runStatus = 'idle';
    staged = [{ path: 'knowledge/a.md', status: 'added', additions: 1, deletions: 0, diff: '' }];
    open(withRun());
    const publish = await screen.findByRole('button', { name: 'Publish to the brain' });
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/staged')) throw new TypeError('Failed to fetch');
      return usual(input, init);
    });
    const reads = () => fetchMock.mock.calls.filter(([input]) => input === '/api/brain').length;
    const before = reads();
    fireEvent.click(publish);
    expect(await screen.findByText(/The files can still be published: look again in a minute\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish again' })).toBeNull();
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('does not offer to publish again when the server had no answer in time: the publish can still be done', async () => {
    const error = 'Madison did not answer. Check that she runs, and try again.';
    runStatus = 'idle';
    staged = [{ path: 'knowledge/a.md', status: 'added', additions: 1, deletions: 0, diff: '' }];
    open(withRun());
    const publish = await screen.findByRole('button', { name: 'Publish to the brain' });
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith('/staged') ? Response.json({ error }, { status: 502 }) : usual(input, init),
    );
    fireEvent.click(publish);
    expect(await screen.findByText(error)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish to the brain' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish again' })).toBeNull();
    expect(onPublished).not.toHaveBeenCalled();
    // It was done by now: the set-up goes on, with no error.
    starter = false;
    fireEvent.click(screen.getByRole('button', { name: 'Publish to the brain' }));
    await vi.waitFor(() => expect(onPublished).toHaveBeenCalledOnce());
    expect(screen.queryByText(error)).toBeNull();
  });

  it('says why a publish failed, keeps the files, and offers to publish them again', async () => {
    let refusal: object = { error: 'A brain file changed since Madison read it. Ask Madison to build it again.' };
    runStatus = 'idle';
    staged = [{ path: 'knowledge/a.md', status: 'added', additions: 1, deletions: 0, diff: '' }];
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/brain') return Response.json({ starter: true, nodes: [], edges: [] });
      if (url === `/api/setup/brain/${SESSION}`) return Response.json({ status: 'idle', staged });
      return Response.json(refusal, { status: 409 });
    });
    open(withRun());
    fireEvent.click(await screen.findByRole('button', { name: 'Publish to the brain' }));
    expect(await screen.findByText('A brain file changed since Madison read it. Ask Madison to build it again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish to the brain' })).toBeNull();
    expect(screen.getByText('knowledge/a.md')).toBeTruthy();
    refusal = { error: 'Only an owner can publish.' };
    fireEvent.click(screen.getByRole('button', { name: 'Publish again' }));
    expect(await screen.findByText('Only an owner can publish.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish again' })).toBeTruthy();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it('says that it cannot see the build while the server does not answer for it', async () => {
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `/api/setup/brain/${SESSION}` ? Response.json({ error: 'No' }, { status: 502 }) : usual(input, init),
    );
    open(withRun());
    expect(await screen.findByText('Madison cannot see the build now. This page looks again by itself.')).toBeTruthy();
  });

  it('shows the run that the server keeps, says when it wrote nothing, and forgets a chat that is gone', async () => {
    runStatus = 'idle';
    open(withRun());
    expect(await screen.findByText('Madison has finished, with no brain file to publish.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publish to the brain' })).toBeNull();
    // A run that staged nothing, or whose files were rejected, can be left: the choices come back, and the chat stays.
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(await screen.findByRole('radio', { name: 'Import' })).toBeTruthy();
    expect(stories).toEqual([{ brainRun: null, was: SESSION }]);
    cleanup();
    stories = [];
    runStatus = 'closed';
    open(withRun());
    expect(await screen.findByRole('radio', { name: 'Import' })).toBeTruthy();
    expect(stories).toEqual([{ brainRun: null, was: SESSION }]);
  });

  it('stops a build that still runs before it forgets its chat, and forgets nothing when it does not stop', async () => {
    const fetchNow = fetchMock.getMockImplementation()!;
    let stops = false;
    const asked: string[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') asked.push(url);
      if (url !== `/api/chat/sessions/${SESSION}/interrupt`) return fetchNow(input, init);
      return stops ? Response.json({ ok: true }) : Response.json({ error: 'The agent service does not answer.' }, { status: 503 });
    });
    open(withRun());
    fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
    expect(await screen.findByText('The agent service does not answer.')).toBeTruthy();
    expect(stories).toEqual([]);
    stops = true;
    asked.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(await screen.findByRole('radio', { name: 'Import' })).toBeTruthy();
    expect(asked).toEqual([`/api/chat/sessions/${SESSION}/interrupt`, '/api/setup/story']);
  });

  it('says in the step why a build has no file: the page that Madison could not read, or the refused key and the way to change it', async () => {
    runStatus = 'idle';
    end = { text: 'The page could not be fetched: the name points to a private network.', error: false };
    open(withRun());
    expect(await screen.findByText(end.text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check the model' })).toBeNull();
    cleanup();
    end = { text: 'Anthropic refused the key that Madison uses. The owner can change it in Settings.', error: true };
    open(withRun());
    expect(await screen.findByText('Anthropic refused your key. Change it.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check the model' }));
    expect(onModel).toHaveBeenCalledOnce();
  });

  const REASON = 'Google is busy now. This is not a problem with your key or with Madison: try again in a few minutes.';
  const failedRun = () => {
    runStatus = 'idle';
    end = { text: REASON, error: true, failed: true };
  };

  it('a run that failed says so and why, and Try again has Madison go on in the same chat', async () => {
    failedRun();
    open(withRun());
    expect(await screen.findByText('Madison could not finish your brain.')).toBeTruthy();
    expect(screen.queryByText(/Madison has finished/)).toBeNull();
    expect(screen.getByText(REASON)).toBeTruthy();
    expect(onBuild).toHaveBeenLastCalledWith('ended');
    fireEvent.click(screen.getByRole('button', { name: 'Check the model' }));
    expect(onModel).toHaveBeenCalledOnce();
    again = () => {
      runStatus = 'running';
      return Response.json({ sessionId: SESSION });
    };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Madison is building your brain.')).toBeTruthy();
    expect(screen.queryByText(REASON)).toBeNull();
    expect(agains).toBe(1);
    expect(onBuild).toHaveBeenLastCalledWith('works');
  });

  it('a run that failed after it wrote files says it too, and the files can still be published', async () => {
    failedRun();
    staged = [{ path: 'knowledge/a.md', status: 'added', additions: 1, deletions: 0, diff: '' }];
    open(withRun());
    expect(await screen.findByText('Madison could not finish your brain.')).toBeTruthy();
    expect(screen.getByText(REASON)).toBeTruthy();
    expect(screen.getByText('Madison wrote 1 brain file. Publish it to use it.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish to the brain' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a run that a person stopped says it, with no reason beside it, and Try again has Madison go on', async () => {
    runStatus = 'idle';
    end = { text: 'The build was stopped.', error: false, failed: false, stopped: true };
    open(withRun());
    expect(await screen.findAllByText('The build was stopped.')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Check the model' })).toBeNull();
    expect(onBuild).toHaveBeenLastCalledWith('ended');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(agains).toBe(1));
  });

  it('Try again shows the new chat when the old one cannot go on, and says why it was refused', async () => {
    failedRun();
    again = () => Response.json({ error: 'Madison is not logged in to Gemini now.' }, { status: 409 });
    open(withRun());
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Madison is not logged in to Gemini now.')).toBeTruthy();
    expect(screen.getByText(REASON)).toBeTruthy();
    const next = '652f1c2e9b1e8a00123456ff';
    const usual = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `/api/setup/brain/${next}` ? Response.json({ status: 'running', staged: [], end: null }) : usual(input, init),
    );
    again = () => Response.json({ sessionId: next }, { status: 201 });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Madison is building your brain.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the chat' }).getAttribute('href')).toBe(`/chat?conversation=${next}`);
  });

  it('keeps the brand and the website when the person looks at Import, starts over, or reloads the page', async () => {
    const website = () => (screen.getByLabelText('Website') as HTMLInputElement).value;
    open();
    const body = await step();
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'danibikes.com' } });
    fireEvent.click(within(body).getByRole('radio', { name: 'Import' }));
    fireEvent.click(within(body).getByRole('radio', { name: 'From a website' }));
    expect(website()).toBe('danibikes.com');
    cleanup();
    runStatus = 'idle';
    open(withRun());
    fireEvent.click(await screen.findByRole('button', { name: 'Start over' }));
    await step();
    expect(website()).toBe('danibikes.com');
  });

  it('in the cloud asks for no key: the step before has it', async () => {
    open(setup({ cloud: true }));
    await step();
    expect(screen.queryByLabelText(/API key$/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Build my brain' })).toBeTruthy();
  });

  it('says the error of the route, and leaves the brand empty while the company name is the example', async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input) === '/api/brain'
        ? Response.json({ starter: true, nodes: [], edges: [] })
        : Response.json({ error: 'Enter a web address, like yourbrand.com' }, { status: 400 }),
    );
    open(setup({ company: { name: 'Acme Bikes', asksName: true } }));
    fireEvent.click(within(await step()).getByRole('radio', { name: 'From a website' }));
    expect((screen.getByLabelText('Brand name') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Brand name'), { target: { value: 'Dani' } });
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build my brain' }));
    expect(await screen.findByText('Enter a web address, like yourbrand.com')).toBeTruthy();
  });

  it('on a Codex or a Gemini install, builds from a website with that login, whatever the Claude login', async () => {
    for (const state of ['ok', 'needed'] as const) {
      open(
        setup({
          claude: { state, setup: 'docker', kind: null, setting: null },
          model: { runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' },
        }),
      );
      fireEvent.click(within(await step()).getByRole('radio', { name: 'From a website' }));
      expect(screen.getByRole('button', { name: 'Build my brain' })).toBeTruthy();
      cleanup();
    }
    open(setup({ model: { runtime: 'gemini', needed: false, signedIn: true, how: 'settings_key' } }));
    fireEvent.click(within(await step()).getByRole('radio', { name: 'From a website' }));
    expect(screen.getByRole('button', { name: 'Build my brain' })).toBeTruthy();
  });

  it('offers the build with no login too: the press asks for the model', async () => {
    for (const answer of [
      setup({ model: { runtime: 'codex', needed: true, signedIn: false, how: null } }),
      setup({ claude: { state: 'needed', setup: 'docker', kind: null, setting: null } }),
      setup({ agentDown: true }),
    ]) {
      open(answer);
      fireEvent.click(within(await step()).getByRole('radio', { name: 'From a website' }));
      expect(screen.getByRole('button', { name: 'Build my brain' })).toBeTruthy();
      cleanup();
    }
  });

  it('is a done row once the brain has the company, and says so in one line when the brain cannot be read', async () => {
    starter = false;
    open();
    const card = await screen.findByRole('group', { name: 'Your brain' });
    expect(within(card).getByText('Madison knows your company.')).toBeTruthy();
    expect(within(card).queryByRole('button')).toBeNull();
    cleanup();
    fetchMock.mockImplementation(async () => Response.json({ error: 'down' }, { status: 503 }));
    open();
    expect(await screen.findByText("The brain can't be read now. Skip this step, and fill it later on the Brain page.")).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Import' })).toBeNull();
  });
});
