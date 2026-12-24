/**
 * The two halves of the backup check (.github/workflows/backup.yml), against a Madison that runs with compose.yaml and the
 * fake model (.github/fake-model).
 *
 *   node .github/backup-check/check.mjs before <file>   signs in with the Zernio key (the first run stores it), has a chat, approves one
 *                                                       learning, leaves one staged; notes it in <file>
 *   node .github/backup-check/check.mjs after <file>    the same chat and the same learnings are there, and the chat goes on.
 *                                                       The stored key cannot be read, because MADISON_SECRET_KEY is another one, so
 *                                                       nobody signs in until the key is in .env as ZERNIO_API_KEY
 *   node .github/backup-check/check.mjs kept <file>     the same, in a new folder with the .env and the company folder of the Madison
 *                                                       that made <file>, on its volumes: the stored key opens
 *
 * FAKE_ZERNIO_KEY is the key that the fake Zernio takes.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const WEB = `http://127.0.0.1:${process.env.MADISON_PORT ?? 3000}`;
const ANSWER = 'Hello from the fake model.';
const KEY = process.env.FAKE_ZERNIO_KEY;
if (!KEY) throw new Error('FAKE_ZERNIO_KEY is not set');
const [mode, noteFile] = process.argv.slice(2);
let cookie = '';

async function call(path, { method = 'GET', body, expected = [200, 201, 202] } = {}) {
  const form = body instanceof FormData;
  const send = () =>
    fetch(`${WEB}${path}`, {
      method,
      headers: { origin: WEB, cookie, ...(body && !form ? { 'content-type': 'application/json' } : {}) },
      body: body && !form ? JSON.stringify(body) : body,
      redirect: 'manual',
    });
  // After `docker compose up -d` the web container is a new one, and the kept-open connection of the old one is closed: undici
  // does not repeat a POST on it. The first call after that is a sign-in that is refused or made again, so one more try is safe.
  const response = await send().catch((error) => {
    if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
    return send();
  });
  const text = await response.text();
  if (!expected.includes(response.status)) throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
  return { response, text };
}

async function until(what, read) {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 1000))) {
    const found = await read();
    if (found) return found;
  }
  throw new Error(`Gave up waiting for ${what}`);
}

const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8' });

async function signIn() {
  await call('/api/auth/sign-in/local', { method: 'POST', body: {}, expected: [400] });
  const { response } = await call('/api/auth/sign-in/local', { method: 'POST', body: { key: KEY } });
  cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

async function events(id) {
  const all = [];
  for (;;) {
    const page = JSON.parse((await call(`/api/chat/sessions/${id}?after=${all.at(-1)?.seq ?? 0}`)).text).events;
    if (page.length === 0) return all;
    all.push(...page);
  }
}

/** Sends a message and returns the text of the assistant that `isAnswer` accepts. */
async function say(id, text, isAnswer) {
  const before = (await events(id)).length;
  const form = new FormData();
  form.set('messageId', randomBytes(12).toString('hex'));
  form.set('text', text);
  await call(`/api/chat/sessions/${id}/messages`, { method: 'POST', body: form });
  const isNew = async (type) => (await events(id)).slice(before).filter((event) => event.type === type);
  const answer = await until(`an answer to "${text.slice(0, 60)}"`, async () =>
    (await isNew('assistant.message'))
      .flatMap(({ payload }) => payload.content)
      .map((block) => block.text ?? '')
      .filter(Boolean)
      .find(isAnswer),
  );
  await until('the chat to be idle', async () => (await isNew('session.status')).at(-1)?.payload.status === 'idle');
  return answer;
}
const SAID = 'The tool said: ';
const tool = (id, name, input) =>
  say(id, `call:${Buffer.from(JSON.stringify({ name, input })).toString('base64')}`, (text) => text.startsWith(SAID)).then((text) =>
    text.slice(SAID.length),
  );

const stagedSet = (list) => list.findLast(({ type }) => type === 'session.staged')?.payload;
const stagedIn = (list) => stagedSet(list)?.files.map(({ path }) => path) ?? [];
const inCompany = (...args) => execFileSync('git', ['-C', 'company', ...args], { encoding: 'utf8' });

/** Approves the staged learnings, and waits until the company folder has `path` in its last commit. */
async function approve(id, path) {
  const version = await until(`${path} to be staged`, async () => {
    const list = await events(id);
    return stagedIn(list).includes(path) && stagedSet(list).version;
  });
  await call(`/api/chat/sessions/${id}/staged`, { method: 'POST', body: { decision: 'approve', seen: { version, files: {} } } });
  await until(`${path} in the company folder`, () => inCompany('show', '--name-only', '--format=', 'HEAD').includes(path));
}

const failed = [];
function check(what, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${detail}`}`);
  if (!ok) failed.push(what);
}

const readSetup = async () => JSON.parse((await call('/api/setup')).text);
/** After a sign-in with the key: the page knows it, and the agent service has it. */
async function waitForKey(source) {
  const { zernioKey } = await until('the agent to have the key', async () => {
    const setup = await readSetup();
    return setup.agentHasKey && setup;
  });
  check(
    `the key is ${source === 'env' ? 'the one of .env' : 'stored'}`,
    zernioKey?.source === source && (source === 'env' || zernioKey.last4 === KEY.slice(-4)),
    JSON.stringify(zernioKey),
  );
}

/** The set-up to its end, as a person with no ad account does it: a chat starts only after that. No ad account, so no check starts. */
async function finishSetup() {
  const noAdAccounts = `fetch('http://127.0.0.1:4010/__control/scenario', { method: 'POST', body: '{"adAccounts":{}}' }).then((r) => process.exit(r.ok ? 0 : 1))`;
  execFileSync('docker', ['compose', 'exec', '-T', 'fake-zernio', 'node', '-e', noAdAccounts]);
  await call('/api/setup/story', { method: 'POST', body: { step: 'connect', outcome: 'no_ad_account' } });
  await call('/api/setup/done', { method: 'POST' });
}

const FIRST = 'The first message, before the backup';
const NEXT = 'The next message, after the restore';

if (mode === 'before') {
  await signIn();
  await waitForKey('stored');
  await finishSetup();
  const { session } = JSON.parse((await call('/api/chat/sessions', { method: 'POST', body: {} })).text);
  const id = session.id ?? session._id;
  const workspace = `/data/work/chats/${id}`;
  await say(id, FIRST, (text) => text === ANSWER);
  await tool(id, 'Write', { file_path: `${workspace}/knowledge/approved.md`, content: 'An approved learning\n' });
  await approve(id, 'knowledge/approved.md');
  await tool(id, 'Write', { file_path: `${workspace}/knowledge/staged.md`, content: 'A staged learning\n' });
  await tool(id, 'Bash', { command: 'echo "from the shell" > notes.txt', description: 'Write a note' });
  await until('the staged learning', async () => stagedIn(await events(id)).includes('knowledge/staged.md'));
  const { story } = await readSetup();
  writeFileSync(noteFile, JSON.stringify({ id, head: inCompany('rev-parse', 'HEAD').trim(), events: await events(id), story }));
  console.log(`Chat ${id}: one learning approved, one staged`);
} else if (mode === 'after' || mode === 'kept') {
  const { id, head, events: old, story } = JSON.parse(readFileSync(noteFile, 'utf8'));
  const workspace = `/data/work/chats/${id}`;
  // The first time after a restore with another MADISON_SECRET_KEY: Madison has its owner and cannot read the stored key. A key
  // that Zernio knows proves nothing about who the owner is, so nobody signs in. docs/user/backup.md: put the key in .env.
  if (mode === 'after' && !/^ZERNIO_API_KEY=./m.test(readFileSync('.env', 'utf8'))) {
    const refused = await call('/api/auth/sign-in/local', { method: 'POST', body: { key: KEY }, expected: [403] });
    check(
      'the stored key does not open with another MADISON_SECRET_KEY, and nobody signs in',
      JSON.parse(refused.text).code === 'no_key_on_file' && refused.response.headers.getSetCookie().length === 0,
      refused.text,
    );
    appendFileSync('.env', `\nZERNIO_API_KEY=${KEY}\n`);
    compose('up', '-d', '--wait', '--wait-timeout', '180');
  }
  await signIn();
  // Kept: the same MADISON_SECRET_KEY, so the stored key opens.
  await waitForKey(mode === 'kept' ? 'stored' : 'env');

  // A note of a Madison from before the set-up page has no steps.
  if (story && mode === 'kept') {
    const { story: kept } = await readSetup();
    // Up to 0.1.2 the set-up had a step for the model, `claude`, before `brain`. A later version has every other step as it was. After an
    // update that broke, the old version is back, and its step with it. The files of the folder say which version runs, not the page.
    const [major, minor, patch] = /MADISON_VERSION:-(\d+\.\d+\.\d+)\}/.exec(readFileSync('compose.yaml', 'utf8'))[1].split('.').map(Number);
    const expected =
      major === 0 && (minor < 1 || (minor === 1 && patch < 3))
        ? story
        : {
            ...story,
            steps: story.steps.filter(({ id: step }) => step !== 'claude'),
            current: story.current === 'claude' ? 'brain' : story.current,
          };
    check('the set-up is as far as it was', isDeepStrictEqual(kept, expected), `${JSON.stringify(kept)}, before ${JSON.stringify(story)}`);
  }
  check('the chat is in the list', (await call('/api/chat/sessions')).text.includes(id));
  const now = await events(id);
  check('the chat has the same events', isDeepStrictEqual(now.slice(0, old.length), old), `${now.length} events, ${old.length} before`);
  check('the company folder has the same last commit', inCompany('rev-parse', 'HEAD').trim() === head, inCompany('log', '--oneline', '-3'));
  check('the approved learning is there', readFileSync('company/knowledge/approved.md', 'utf8') === 'An approved learning\n');

  check('the chat answers', (await say(id, NEXT, (text) => text === ANSWER)) === ANSWER);
  // Claude Code goes on in the file of the old conversation; it makes a new one when it does not find that.
  const conversation = (text) =>
    compose('exec', '-T', 'agent', 'sudo', '-n', '-u', 'claude', 'grep', '-rlF', text, '/data/claude/.claude/projects').trim();
  check(
    'it is the same conversation for Claude',
    conversation(NEXT) === conversation(FIRST),
    `${conversation(FIRST)} and ${conversation(NEXT)}`,
  );
  const files = await tool(id, 'Bash', {
    command: 'echo "and again" >> notes.txt; cat notes.txt knowledge/staged.md',
    description: 'Read the notes',
  });
  check(
    'the files of the chat are there, and the agent can write them',
    /from the shell\s+and again\s+A staged learning/.test(files),
    files,
  );
  await tool(id, 'Write', { file_path: `${workspace}/knowledge/new.md`, content: 'A learning after the restore\n' });
  await approve(id, 'knowledge/new.md');
  check('the learning that was staged can be approved', inCompany('show', 'HEAD:knowledge/staged.md') === 'A staged learning\n');
  const errors = (await events(id)).slice(old.length).filter(({ type }) => type === 'error');
  check('the chat has no error', errors.length === 0, JSON.stringify(errors));
} else {
  throw new Error(`Unknown mode ${mode}: before, after or kept`);
}
if (failed.length > 0) throw new Error(`${failed.length} checks failed`);
