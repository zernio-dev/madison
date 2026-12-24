// The real agent CLIs, at the versions of the sandbox image, with the settings that the object writes (cli.ts): each must start, call its
// model through the outbound hook, and end its turn. A fake program in the other tests cannot show a setting that the CLI refuses: the
// Gemini CLI ended with "Invalid auth method selected" before it called its model. The model and Zernio are fakes, and the keys are made up.
//
// A CLI is tested when its variable names its file (ci.yml sets all three, from the pins in infra/docker/): MADISON_TEST_GEMINI_BIN (gemini.js),
// MADISON_TEST_CODEX_BIN and MADISON_TEST_CLAUDE_BIN.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { CHAT_TOOLS } from '@madison/chat-tools';
import { AI_HOST, BRAIN_DIR, FOLDER_SCRIPT, HOME_DIR, TOOLS_HOST, WORK_DIR, ZERNIO_HOST } from '../src/config.ts';
import type { Provider } from '../src/ports.ts';
import { type FakeContainer, type Harness, harness, type Program } from './fakes.ts';
import { IMAGE_DIR, inTest, makeImage } from './image.ts';

const ANSWER = 'Hello from the model.';
const HOSTS_IN = new RegExp(`http://(${[AI_HOST, ZERNIO_HOST, TOOLS_HOST].join('|')})`, 'g');
/** Not under /tmp when there is a choice (a CI runner's folder): Claude Code loads no CLAUDE.md from a folder there. */
const BASE = process.env.RUNNER_TEMP || tmpdir();
/** A real 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** A port that nothing listens on. */
const NOWHERE = 'http://127.0.0.1:9';

/** Runs the real CLI in a folder of its own. The sandbox's three hosts are one local server here, which passes each request to the hook. */
/**
 * `root`: a folder that stays between the runs of one chat, as the saved HOME does; without it, each run has its own. `plain`: the first run
 * gets no folder of Madison, as before the cloud had one. `silent`: a call to the model gets no answer. `env`: more of the CLI's environment.
 */
type RealCli = { root?: string; plain?: boolean; silent?: boolean; env?: Record<string, string> };
function realCli(bin: string, container: () => FakeContainer, opts: RealCli = {}): Program {
  return async ({ exec, out, request, killed }) => {
    const root = opts.root ?? mkdtempSync(join(BASE, 'madison-real-cli-'));
    const home = join(root, 'home');
    const work = join(root, 'work');
    const temp = join(root, 'tmp');
    const brain = join(root, 'brain');
    const image = join(root, 'image');
    // Only HOME stays: the next run has a new sandbox.
    for (const dir of [work, temp, brain, image]) rmSync(dir, { recursive: true, force: true });
    for (const dir of [home, work, temp, brain]) mkdirSync(dir, { recursive: true });
    // The workspace's own brain has one skill, which Madison does not ship.
    mkdirSync(join(brain, 'skills/own-skill'), { recursive: true });
    writeFileSync(join(brain, 'skills/own-skill/SKILL.md'), '---\nname: own-skill\ndescription: What only this company does.\n---\n');
    makeImage(image);
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const [, host, rest] = /^\/([^/]+)(\/.*)$/.exec(req.url ?? '') ?? [];
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (typeof value === 'string' && !['host', 'connection', 'content-length', 'transfer-encoding'].includes(name))
          headers.set(name, value);
      const body = Buffer.concat(chunks);
      const answer = await request(`http://${host}${rest}`, {
        method: req.method,
        headers,
        ...(body.length > 0 ? { body: new Uint8Array(body) } : {}),
      }).catch(() => new Response('refused', { status: 502 }));
      if (opts.silent && host === AI_HOST) return;
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const names: Record<string, string> = { [HOME_DIR]: home, [BRAIN_DIR]: brain, [IMAGE_DIR]: image, [WORK_DIR]: work };
    const hosts = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const local = (text: string) => inTest(text, names).replace(HOSTS_IN, (_all, host: string) => `${hosts()}/${host}`);
    try {
      // The commands that build the agent's folder, run for real, in their order.
      const all = container().execs;
      const last = all.slice(0, all.indexOf(exec)).findLastIndex((e) => e.argv[0] === exec.argv[0]);
      for (const { argv } of opts.plain ? [] : all.slice(last + 1, all.indexOf(exec)))
        if (argv.includes(FOLDER_SCRIPT) || argv[4]?.includes('cp -R'))
          assert.equal(spawnSync(argv[0]!, argv.slice(1).map(local), { cwd: root }).status, 0, argv.join(' ').slice(0, 200));
      // Then the CLI's own files, which the object writes after them.
      for (const [path, content] of container().files) {
        if (!path.startsWith(`${HOME_DIR}/`)) continue;
        mkdirSync(dirname(local(path)), { recursive: true });
        writeFileSync(local(path), local(content));
      }
      // The images of the message, which the object writes as base64 (`base64 -d`).
      for (const [path, content] of container().files) {
        if (!path.startsWith(`${WORK_DIR}/images/`)) continue;
        mkdirSync(dirname(local(path)), { recursive: true });
        writeFileSync(local(path), Buffer.from(content, 'base64'));
      }
      const argv = [...(bin.endsWith('.js') ? [process.execPath, bin] : [bin]), ...exec.argv.slice(1).map(local)];
      // Nothing of this process's environment but the PATH: what the CLI needs, the object must give it.
      const env = Object.fromEntries(Object.entries(exec.options.env ?? {}).map(([name, value]) => [name, local(value)]));
      const child = spawn(argv[0]!, argv.slice(1), {
        cwd: work,
        // The sandbox has no Internet: here a call to any host but the three goes to a closed port.
        env: {
          PATH: process.env.PATH,
          TMPDIR: temp,
          HTTP_PROXY: NOWHERE,
          HTTPS_PROXY: NOWHERE,
          NO_PROXY: '127.0.0.1',
          ...env,
          ...opts.env,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        // A process group of its own: the Gemini CLI starts itself again as a child, which a kill of the first process leaves alive.
        detached: true,
      });
      const stop = () => {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          // it ended already
        }
      };
      let stderr = '';
      child.stderr.on('data', (data) => (stderr += String(data)));
      child.stdin.end(exec.stdin);
      createInterface({ input: child.stdout }).on('line', out);
      const limit = setTimeout(stop, 60_000);
      void killed.then(stop);
      const code = await new Promise<number>((resolve) => child.on('close', (n) => resolve(n ?? 1)));
      clearTimeout(limit);
      stop();
      if (code !== 0) console.log(`${exec.argv[0]} ended with ${code}: ${stderr.slice(-1500)}`);
      return code;
    } finally {
      server.close();
      server.closeAllConnections();
      if (!opts.root) rmSync(root, { recursive: true, force: true });
    }
  };
}

const events = (list: Record<string, unknown>[]): Response =>
  new Response(list.map((event) => `${event.type ? `event: ${String(event.type)}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

/** Each provider's answer to a model call: one text, and its refusal of a key. */
type FakeModel = {
  answer: (url: string, text?: string) => Response;
  refusal: () => Response;
  /** An answer that reads a file of the working folder with the CLI's own tool. */
  read: (path: string) => Response;
  path: RegExp;
  name: string;
};

const START = {
  id: 'm',
  type: 'message',
  role: 'assistant',
  model: 'x',
  content: [],
  stop_reason: null,
  usage: { input_tokens: 1, output_tokens: 1 },
};
const claudeTool = (name: string, input: object): Response =>
  events([
    { type: 'message_start', message: START },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name, input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]);

const MODEL: Record<Provider, FakeModel> = {
  claude: {
    name: 'Anthropic',
    path: /\/anthropic\/v1\/messages/,
    answer: (_url, text = ANSWER) =>
      events([
        { type: 'message_start', message: START },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]),
    read: (path) => claudeTool('Read', { file_path: path }),
    refusal: () => Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 }),
  },
  codex: {
    name: 'OpenAI',
    path: /\/openai\/(?:v1\/)?responses/,
    answer: (_url, text = ANSWER) =>
      events([
        { type: 'response.created', response: { id: 'r1' } },
        {
          type: 'response.output_item.done',
          item: { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text }] },
        },
        { type: 'response.completed', response: { id: 'r1', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ]),
    read: (path) =>
      events([
        { type: 'response.created', response: { id: 'r1' } },
        {
          type: 'response.output_item.done',
          item: {
            type: 'function_call',
            id: 'f1',
            call_id: 'c1',
            name: 'exec_command',
            arguments: JSON.stringify({ cmd: `cat ${path}`, max_output_tokens: 60_000 }),
          },
        },
        { type: 'response.completed', response: { id: 'r1', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ]),
    refusal: () =>
      Response.json(
        { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } },
        { status: 401 },
      ),
  },
  gemini: {
    name: 'Google',
    path: /\/google-ai-studio\/v1beta\/models\/[^/]+:streamGenerateContent/,
    answer: (url, text = ANSWER) => {
      const say = (words: string) => ({
        candidates: [{ content: { role: 'model', parts: [{ text: words }] }, finishReason: 'STOP', index: 0 }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      });
      if (url.includes(':streamGenerateContent')) return events([say(text)]);
      // With no model chosen, the CLI first asks a small model which one to use: an answer as JSON.
      return Response.json({
        ...say(JSON.stringify({ reasoning: 'x', model_choice: 'pro', complexity_reasoning: 'x', complexity_score: 90 })),
        totalTokens: 1,
      });
    },
    read: (path) =>
      events([
        {
          candidates: [
            {
              content: { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { file_path: path } } }] },
              finishReason: 'STOP',
              index: 0,
            },
          ],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        },
      ]),
    refusal: () =>
      Response.json(
        {
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key.',
            status: 'INVALID_ARGUMENT',
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
          },
        },
        { status: 400 },
      ),
  },
};

/** Zernio's MCP server, as far as a CLI needs it to connect: no tools. */
function zernio(body: string): Response {
  const message = (body ? JSON.parse(body) : {}) as { id?: unknown; method?: string; params?: { protocolVersion?: string } };
  if (message.id === undefined) return new Response(null, { status: 202 });
  const result =
    message.method === 'initialize'
      ? {
          protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'zernio', version: '1' },
        }
      : { tools: [] };
  return Response.json({ jsonrpc: '2.0', id: message.id, result });
}

const BINS: Record<Provider, string | undefined> = {
  claude: process.env.MADISON_TEST_CLAUDE_BIN,
  codex: process.env.MADISON_TEST_CODEX_BIN,
  gemini: process.env.MADISON_TEST_GEMINI_BIN,
};

/** The text of a model call as the model reads it: the JSON's strings, with their line ends. */
const textOf = (body: string): string => {
  const parts: string[] = [];
  JSON.parse(body, (_key, value: unknown) => {
    if (typeof value === 'string') parts.push(value);
    return value;
  });
  return parts.join('\n');
};

/** What makes a run Madison, in the first call that has the person's words: who she is, her safety rules, her skills and the company's own. */
function assertMadison(text: string, who: string, tools: readonly string[] = CHAT_TOOLS): void {
  for (const part of [
    'You are Madison',
    'You run in the cloud',
    'Ad account changes are staged, never applied',
    'Every other tool that writes is off limits',
    'company-brain',
    'finding-triage',
    'What only this company does.',
  ])
    assert.ok(text.includes(part), `${who}: the model did not get "${part}"`);
  // A tool that is not there is not named: no promise of a chart that never comes.
  for (const tool of ['render_chart', 'publish_report', 'propose_rule', 'ask_question', 'propose_plan', 'create_routine'])
    assert.equal(text.includes(tool), tools.includes(tool), `${who}: ${tool} in what the model reads`);
}

for (const provider of ['claude', 'codex', 'gemini'] as const) {
  const bin = BINS[provider];
  const model = MODEL[provider];

  /** One chat turn on the real CLI: how it ended, what the chat says, and the model calls that left the hook. */
  const turn = async (answer: (url: string, body: string) => Response, message = 'How are my ads doing?', opts: RealCli = {}) => {
    const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
    h.upstream.answer = (url, body) => (url.includes('mcp.zernio.com') ? zernio(body) : answer(url, body));
    // The sandbox finds the skill files that a message names (filesThere).
    h.container.helper = (argv) => {
      const at = argv.findIndex((arg) => arg.includes('for path; do'));
      if (at < 0) return undefined;
      const skills = argv.slice(at + 3).filter((path) => path.startsWith('.claude/skills/'));
      return { code: 0, out: new TextEncoder().encode(skills.join('\n')) };
    };
    h.container.programs = [realCli(bin!, () => h.container, opts)];
    assert.equal(await h.send('chat-1', message), null);
    await h.settle();
    return { h, calls: h.upstream.got.filter((call) => model.path.test(call.url)) };
  };

  test(
    `${provider}: the real CLI starts with the cloud's settings, calls its model through the hook, and answers`,
    { skip: !bin },
    async () => {
      const { h, calls } = await turn((url) => model.answer(url));
      assert.ok(calls.length > 0, `no model call left the sandbox: ${h.upstream.got.map((call) => call.url).join(' ')}`);
      const first = calls.map((call) => textOf(call.body)).find((text) => text.includes('How are my ads doing?'));
      assert.ok(first);
      assertMadison(first, provider);
      assert.deepEqual(h.socket.texts(), ['user: How are my ads doing?', `assistant: ${ANSWER}`]);
      assert.equal(h.socket.turns().at(-1), 'done');
    },
  );

  test(`${provider}: a key that the provider refuses is told as that, not as a CLI that did not start`, { skip: !bin }, async () => {
    const { h, calls } = await turn(model.refusal);
    assert.ok(calls.length > 0);
    assert.match(h.socket.texts().at(-1)!, new RegExp(`^notice: ${model.name} refused the key that Madison uses`));
  });

  if (provider === 'gemini')
    test(
      'gemini: with no chosen model it calls only the first model and then the second, never a Pro model or one that picks a model',
      { skip: !bin },
      async () => {
        const busy = () =>
          Response.json({ error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }, { status: 503 });
        const models = (h: Harness) => h.upstream.got.flatMap(({ url }) => /\/models\/([^/:]+):/.exec(url)?.[1] ?? []);
        const well = await turn((url) => model.answer(url));
        assert.deepEqual(new Set(models(well.h)), new Set(['gemini-3.8-flash']));
        let refused = 0;
        const switched = await turn((url) => (refused++ < 2 ? busy() : model.answer(url)));
        assert.deepEqual(models(switched.h).slice(0, 3), ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']);
        assert.equal(switched.h.socket.texts().at(-1), `assistant: ${ANSWER}`);
        const never = await turn(busy);
        assert.deepEqual(models(never.h), ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']);
        assert.match(never.h.socket.texts().at(-1)!, /^notice: Google is busy with this model\. Try again in a minute/);
        // With no word from Google the program gives a call up, after a minute (here sooner), and that counts as a try too.
        const silent = await turn((url) => model.answer(url), undefined, { silent: true, env: { GEMINI_API_HEADERS_TIMEOUT_MS: '500' } });
        assert.deepEqual(models(silent.h), Array(3).fill('gemini-3.8-flash'));
        assert.match(silent.h.socket.texts().at(-1)!, /^notice: Google did not answer\. Try again in a minute\./);
      },
    );

  if (provider === 'claude')
    test(
      'claude: an organization that refuses a field of Claude Code gets its answer, with one new try a run',
      { skip: !bin },
      async () => {
        const message = 'The requested features are not available for HIPAA-configured organizations: context_management.';
        const refused = () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 });
        const hasField = (body: string) => 'context_management' in JSON.parse(body);
        const { h, calls } = await turn((url, body) => (body && hasField(body) ? refused() : model.answer(url)));
        assert.equal(h.socket.turns().at(-1), 'done');
        assert.deepEqual(h.socket.texts(), ['user: How are my ads doing?', `assistant: ${ANSWER}`]);
        const sent = calls.filter((call) => hasField(call.body)).length;
        assert.ok(sent > 0, 'Claude Code does not send the field any more: then the new try can go');
        assert.equal(sent, 1);
        assert.ok(calls.length > 1);
      },
    );

  test(`${provider}: /company-brain, as the set-up's Brain step sends it, gives the model that skill`, { skip: !bin }, async () => {
    const message = '/company-brain https://shop.example/\n\nFrom the set-up: the brand is "Example Shop".';
    // The note before the message names the file of the skill, and the model here reads it in its first answer.
    const file = '.claude/skills/company-brain/SKILL.md';
    let asked = false;
    const { h, calls } = await turn((url) => {
      if (asked || !model.path.test(url)) return model.answer(url);
      asked = true;
      return model.read(file);
    }, message);
    assert.equal(h.socket.turns().at(-1), 'done');
    const text = textOf(calls.at(-1)!.body);
    assert.ok(text.includes(`- Command /company-brain: the skill "Company brain". Read \`${file}\` and follow it for this message.`));
    assert.ok(text.includes('https://shop.example/'));
    assert.ok(text.includes('From the set-up (nobody answers)'), 'the text of the skill reached the model');
  });

  test(`${provider}: the model gets the image of a message, also in a chat that goes on`, { skip: !bin }, async () => {
    const root = mkdtempSync(join(BASE, 'madison-real-cli-'));
    try {
      let asked = false;
      const chatImages = { typeOf: () => 'image/png', save: async () => {}, read: async () => null, drop: async () => {} };
      const h = harness({ deps: { chatImages, modelChoice: async () => ({ provider, model: null }) } });
      h.upstream.answer = (url, body) => {
        if (url.includes('mcp.zernio.com')) return zernio(body);
        // Gemini reads the file with its own tool, as its message says.
        if (provider !== 'gemini' || asked || !model.path.test(url) || !body.includes('images/1.png')) return model.answer(url);
        asked = true;
        return model.read('images/1.png');
      };
      h.container.programs = [realCli(bin!, () => h.container, { root }), realCli(bin!, () => h.container, { root })];
      assert.equal(await h.send('chat-1', 'The first question.'), null);
      await h.settle();
      const sent = { chatId: 'chat-1', messageId: 'with-image', text: 'What is in this picture?', userEmail: 'staff@example.com' };
      assert.equal((await h.workspace.sendMessage({ ...sent, images: [new Uint8Array(PNG)] })).ok, true);
      await h.settle();
      assert.deepEqual(h.socket.turns(), ['running', 'done', 'running', 'done']);
      const last = h.upstream.got.filter((call) => model.path.test(call.url)).at(-1)!.body;
      for (const part of ['The first question.', 'What is in this picture?']) assert.ok(last.includes(part), part);
      // A CLI may write the PNG again, but it stays one.
      assert.match(last, /iVBORw0KGgo/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`${provider}: a chat that began before the cloud had Madison's instructions gets them when it goes on`, { skip: !bin }, async () => {
    const root = mkdtempSync(join(BASE, 'madison-real-cli-'));
    try {
      const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
      h.upstream.answer = (url, body) => (url.includes('mcp.zernio.com') ? zernio(body) : model.answer(url));
      h.container.programs = [realCli(bin!, () => h.container, { root, plain: true }), realCli(bin!, () => h.container, { root })];
      await h.send('chat-1', 'The first question.');
      await h.settle();
      await h.send('chat-1', 'The second question.');
      await h.settle();
      assert.deepEqual(h.socket.turns(), ['running', 'done', 'running', 'done']);
      const calls = h.upstream.got.filter((call) => model.path.test(call.url)).map((call) => textOf(call.body));
      const second = calls.find((text) => text.includes('The second question.'))!;
      assert.ok(second.includes('The first question.'), 'the same conversation');
      assertMadison(second, provider);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`${provider}: a job is Madison too, and gives its answer as JSON`, { skip: !bin }, async () => {
    const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
    h.upstream.answer = (url, body) =>
      url.includes('mcp.zernio.com')
        ? zernio(body)
        : provider === 'claude' && !body.includes('"tool_result"')
          ? claudeTool('StructuredOutput', { said: 'All is well.' })
          : model.answer(url, provider === 'claude' ? undefined : '{"said":"All is well."}');
    h.container.programs = [realCli(bin!, () => h.container)];
    const schema = { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false };
    const prompt = 'First read `.claude/skills/finding-triage/SKILL.md` and follow it.';
    assert.deepEqual(await h.workspace.runJob('job-1', prompt, schema), { status: 'done', result: { said: 'All is well.' } });
    const first = h.upstream.got
      .filter((call) => model.path.test(call.url))
      .map((call) => textOf(call.body))
      .find((text) => text.includes(prompt));
    assert.ok(first);
    assertMadison(first, provider, []);
    assert.ok(first.includes('This is a job: nothing that you write in a file is kept.'));
  });
}
