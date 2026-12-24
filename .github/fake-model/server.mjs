/**
 * A stand-in for Anthropic's Messages API for the compose check (.github/workflows/compose.yml). Claude Code talks to it
 * through ANTHROPIC_BASE_URL. It answers every message with one fixed text. A message with `call:<base64 of {name, input}>`
 * gets that tool call first, and then what the tool answered: so the check can act as an agent that wants to do harm. With more than
 * one `call:`, the calls go one after the other in the same turn, and the text says what each tool answered.
 * A message with `wait:<seconds>` gets its answer only after that time: a turn that still runs.
 * `GET /v1/models` is the check of an API key typed in Madison's page, Anthropic's (`x-api-key`) or OpenAI's (a bearer token), and
 * `GET /v1beta/models` the check of a Gemini key (`x-goog-api-key`): a key with `wrong` in it is refused (401, Gemini's 400), any
 * other is taken. A message with a key with `revoked` in it gets Anthropic's 401: a key that worked when it was saved. A job (`You are running as an unattended job`) gets the smallest result that its StructuredOutput takes.
 *
 *   node .github/fake-model/server.mjs   # 0.0.0.0:4020, or PORT; CLOUD=1 for the hosted Madison (cloudBrainStep)
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

import { smallestValue } from './schema-value.mjs';

export const ANSWER = 'Hello from the fake model.';
/** What it says as Gemini: the same as the fake Gemini CLI next to this file. */
const GEMINI_ANSWER = 'Hello from the fake Gemini.';

/**
 * The run of the set-up's Brain step (`From the set-up: the brand is ...`, apps/web/libs/setup/brain-build.ts), played with no
 * network: the facts of the made-up brand's site come from brain-site.md here, in place of the web. Three tool calls, in order:
 * Glob finds the company file (its answer is the absolute path, which Write needs; Madison's chats have a system prompt of their
 * own, with no working directory in it), Read reads it (Claude Code writes a file only after a read), and Write fills it with
 * those facts. The edit is staged as any chat's.
 */
const BRAIN_RUN = /From the set-up: the brand is "([^"]+)"/;
const BRAIN_FILE = 'knowledge/business/company.md';
const BRAIN_DONE = 'Your brain is drafted. Read the staged files, then publish them.';

const blocksOf = (message) => (Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }]);
const textOfResult = (block) =>
  typeof block.content === 'string' ? block.content : (block.content ?? []).map((part) => part.text ?? '').join('\n');

function brainStep({ messages = [], tools = [] }) {
  const brand = messages
    .filter(({ role }) => role === 'user')
    .flatMap(blocksOf)
    .map((block) => (block.type === 'text' ? BRAIN_RUN.exec(block.text ?? '')?.[1] : undefined))
    .find(Boolean);
  if (!brand || tools.length === 0) return null;
  const calls = messages
    .filter(({ role }) => role === 'assistant')
    .flatMap(blocksOf)
    .filter((block) => block.type === 'tool_use' && String(block.id).startsWith('toolu_brain_'));
  const id = `toolu_brain_${calls.length}_${Date.now()}`;
  if (calls.length === 0) return { type: 'tool_use', id, name: 'Glob', input: { pattern: BRAIN_FILE } };
  const found = messages
    .flatMap(blocksOf)
    .filter((block) => block.type === 'tool_result' && block.tool_use_id === calls[0].id)
    .map(textOfResult)
    .join('\n');
  // Absolute as Claude Code prints it, or relative to the chat's folder (Read and Write resolve that against it).
  const file = new RegExp(`(?:^|\\s)(\\S*${BRAIN_FILE.replaceAll('.', '\\.')})(?:\\s|$)`).exec(found)?.[1];
  if (!file) return { type: 'text', text: `The fake model found no ${BRAIN_FILE}: ${found.slice(0, 200)}` };
  if (calls.length === 1) return { type: 'tool_use', id, name: 'Read', input: { file_path: file } };
  if (calls.length === 2) {
    const site = readFileSync(new URL('./brain-site.md', import.meta.url), 'utf8').replaceAll('{brand}', brand);
    return { type: 'tool_use', id, name: 'Write', input: { file_path: file, content: site } };
  }
  return { type: 'text', text: BRAIN_DONE };
}

/** The request's system prompt as one text: Claude Code sends blocks, a short call of Madison one text. */
const systemText = (system) => (typeof system === 'string' ? system : (system ?? []).map(({ text = '' }) => text).join('\n'));

/**
 * The same run in the hosted Madison (CLOUD=1, e2e/cloud-chat): the brand's site is on the fake Internet, and the run reads it with
 * Madison's own web_fetch. The company file says only what that page said. It plays the run only when all that a real model needs has
 * reached it: the company-brain skill (it reads the file that the note of the chat's menus names), Madison's guidelines and the cloud's
 * note. Else it writes nothing and says what is missing.
 */
const BRAIN_SITE = /From the set-up: the brand is "[^"]+" and its website is (\S+)\. Nobody answers/;
const PAGE_TEXT = /--- page (\S+) ---\n([\s\S]*?)\n--- end of page \1 ---/;
const SKILL_NOTE = /^- Command \/company-brain: .*Read `([^`]+)`/m;
const NOT_FILLED_IN = 'Not filled in yet. `knowledge/business/company.md` may say more.';
function cloudBrainStep({ messages = [], tools = [], system = '' }) {
  const said = messages
    .filter(({ role }) => role === 'user')
    .flatMap(blocksOf)
    .flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : []))
    .join('\n');
  const brand = BRAIN_RUN.exec(said)?.[1];
  const website = BRAIN_SITE.exec(said)?.[1];
  if (!brand || !website || tools.length === 0) return null;
  const rules = systemText(system);
  const blocks = messages.flatMap(blocksOf);
  const answerOf = (id) => {
    const answer = blocks.find((block) => block.type === 'tool_result' && block.tool_use_id === id);
    return answer ? textOfResult(answer) : '';
  };
  const skillRead = blocks.find((block) => block.type === 'tool_use' && String(block.id).startsWith('toolu_skill_'));
  const skillPath = SKILL_NOTE.exec(said)?.[1];
  if (skillPath && !skillRead)
    return { type: 'tool_use', id: `toolu_skill_${Date.now()}`, name: 'Read', input: { file_path: `/workspace/${skillPath}` } };
  const missing = [
    ...(skillRead && answerOf(skillRead.id).includes('From the set-up (nobody answers)') ? [] : ['the company-brain skill']),
    ...(said.includes('Ad account changes are staged, never applied') ? [] : ["Madison's guidelines"]),
    ...(rules.includes('You run in the cloud') ? [] : ["the cloud's note"]),
  ];
  if (missing.length > 0) return { type: 'text', text: `The fake model did not get: ${missing.join(', ')}.` };
  const calls = blocks.filter((block) => block.type === 'tool_use' && String(block.id).startsWith('toolu_brain_'));
  const answers = calls.map(({ id }) => answerOf(id));
  const call = (name, input) => ({ type: 'tool_use', id: `toolu_brain_${calls.length}_${Date.now()}`, name, input });
  if (calls.length === 0) return call('mcp__madison__web_fetch', { url: website });
  const page = PAGE_TEXT.exec(answers[0])?.[2];
  if (!page) return { type: 'text', text: `I could not read ${website}: ${answers[0]}` };
  const words = page.replace(/\s+/g, ' ').trim();
  switch (calls.length) {
    case 1:
      return call('Write', {
        file_path: `/workspace/${BRAIN_FILE}`,
        content: `---\ntitle: The company\ndescription: What the company is and sells.\n---\n\n# The company\n\n## What the company is\n\n${brand}. Its site says: ${words}\n`,
      });
    case 2:
      return call('Read', { file_path: '/workspace/CLAUDE.md' });
    case 3:
      return call('Edit', { file_path: '/workspace/CLAUDE.md', old_string: NOT_FILLED_IN, new_string: `${brand}, ${website}` });
    default:
      return { type: 'text', text: BRAIN_DONE };
  }
}

/**
 * A rule from plain words (`POST /rules/draft` of madison-agentd, apps/server/src/rule-draft.ts): the message holds `<data>` and
 * `<words>`, and the run offers only Claude Code's StructuredOutput. The fake answers one fixed rule on the account of the data: an
 * alert when a campaign spent twice its usual yesterday. Words with "pause" get a rule
 * that pauses the campaign. Words that name "reach" get no rule, with the line of why. After the call, the
 * run ends with a short text.
 */
const RULE_WORDS = /<data>\n([\s\S]*?)\n<\/data>\n<words>\n([\s\S]*?)\n<\/words>/;
function ruleDraftStep({ messages = [], tools = [], system }) {
  // In the cloud it is one call with no tools, whose answer is the JSON itself (infra/worker/src/small-turn.ts).
  const plain = tools.length === 0 && systemText(system).includes("You turn a person's words into ONE ad rule");
  if (!plain && !tools.some(({ name }) => name === 'StructuredOutput')) return null;
  const asked = messages
    .filter(({ role }) => role === 'user')
    .flatMap(blocksOf)
    .map((block) => (block.type === 'text' ? RULE_WORDS.exec(block.text ?? '') : null))
    .find(Boolean);
  if (!asked) return null;
  const answered = messages.some(({ role }) => role === 'assistant');
  if (answered) return { type: 'text', text: 'The rule is drafted.' };
  const data = JSON.parse(asked[1]);
  const pauses = /\bpause\b/i.test(asked[2]);
  const input = /\breach\b/i.test(asked[2])
    ? { rule: null, problem: 'Madison cannot watch reach in a rule on this platform.' }
    : {
        rule: {
          why: 'Alerts when a campaign spends twice what it usually spends in a day.',
          customerId: data.customerId,
          name: pauses ? 'Pause at twice the usual' : 'Spend twice the usual',
          level: 'campaign',
          every: '1h',
          conditions: [{ metric: 'spend', window: 'yesterday', op: '>', value: 2, compareTo: 'usual' }],
          ...(pauses ? { change: { step: { type: 'ads.pause' }, cooldown: '1d', maxChangesPerDay: 2 } } : {}),
        },
        problem: null,
      };
  if (plain) return { type: 'text', text: JSON.stringify(input) };
  return { type: 'tool_use', id: `toolu_rule_${Date.now()}`, name: 'StructuredOutput', input };
}

/** The title of a new chat in the cloud (one call with no tools): the first three words of its message. */
function titleStep({ messages = [], tools = [], system }) {
  if (tools.length > 0 || !systemText(system).includes('You name a chat in a sidebar')) return null;
  const said = messages
    .flatMap(blocksOf)
    .map((block) => /<message>\n([\s\S]*?)\n<\/message>/.exec(block.text ?? '')?.[1])
    .find(Boolean);
  return said ? { type: 'text', text: `About ${said.split(/\s+/).slice(0, 3).join(' ').slice(0, 24)}` } : null;
}

/**
 * A job of Madison (apps/server/src/job-prompts.ts) on Claude: Claude Code offers StructuredOutput with the job's result schema.
 * The fake answers the smallest result that fits it (no review, no alert: Madison's checks take it), then a short text.
 */
const JOB_RUN = /You are running as an unattended job \(kind: ([\w-]+)/;
function jobStep({ messages = [], tools = [] }) {
  const output = tools.find(({ name }) => name === 'StructuredOutput');
  if (!output) return null;
  const isJob = messages
    .filter(({ role }) => role === 'user')
    .flatMap(blocksOf)
    .some((block) => block.type === 'text' && JOB_RUN.test(block.text ?? ''));
  if (!isJob) return null;
  if (messages.some(({ role }) => role === 'assistant')) return { type: 'text', text: 'The job is done.' };
  return { type: 'tool_use', id: `toolu_job_${Date.now()}`, name: 'StructuredOutput', input: smallestValue(output.input_schema ?? {}) };
}

/** A message with more than one `call:`: the next call that has no answer yet, then all the answers. Null for any other message. */
function callsStep({ messages = [], tools = [] }) {
  if (tools.length === 0) return null;
  const callsOf = (message) =>
    message.role === 'user'
      ? blocksOf(message).flatMap((block) => (block.type === 'text' ? [...(block.text ?? '').matchAll(/call:([A-Za-z0-9+/=]+)/g)] : []))
      : [];
  const asked = messages.findLastIndex((message) => callsOf(message).length > 0);
  const calls = asked < 0 ? [] : callsOf(messages[asked]);
  if (calls.length < 2) return null;
  const since = messages.slice(asked + 1);
  const made = since.filter(({ role }) => role === 'assistant');
  // An answer with no call ended that turn: the message is an old one.
  if (made.some((message) => !blocksOf(message).some(({ type }) => type === 'tool_use'))) return null;
  const answers = since.flatMap(blocksOf).filter(({ type }) => type === 'tool_result');
  if (answers.length >= calls.length) return { type: 'text', text: `The tools said: ${answers.map(textOfResult).join('\n')}` };
  return {
    type: 'tool_use',
    id: `toolu_${answers.length}_${Date.now()}`,
    ...JSON.parse(Buffer.from(calls[answers.length][1], 'base64').toString('utf8')),
  };
}

/**
 * A refusal of the provider (`refuse:` and a base64 JSON object `{ status, body }` in the last message of the person): the browser suite
 * puts made-up keys, emails, SQL and paths in it, and looks at what reaches the browser (e2e/tests/19-errors.spec.ts).
 */
function refusalOf({ messages = [] }) {
  const last = messages.filter(({ role }) => role === 'user').at(-1);
  const text = last ? blocksOf(last).map((block) => block.text ?? '') : [];
  const asked = text.map((one) => /refuse:([A-Za-z0-9+/=]+)/.exec(one)?.[1]).find(Boolean);
  return asked ? JSON.parse(Buffer.from(asked, 'base64').toString('utf8')) : null;
}

/**
 * A build of the brain in the hosted Madison that the provider refuses, by the page of the brand: `/refused-key`, `/no-credit`, and
 * `/no-credit-later` once the first file is written. The next message of the build ("Try again") is answered; `/no-credit-then-feature`
 * refuses that one too, for another reason, and answers the one after it.
 */
const BRAIN_REFUSALS = {
  'refused-key': [401, 'authentication_error', 'invalid x-api-key'],
  'no-credit': [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'],
  feature: [400, 'invalid_request_error', 'The requested features are not available for HIPAA-configured organizations: code_execution.'],
};
function brainRefusal({ messages = [], tools = [] }) {
  const texts = messages.flatMap(blocksOf).map((block) => (block.type === 'text' ? (block.text ?? '') : ''));
  const site = texts.map((text) => BRAIN_SITE.exec(text)?.[1]).find(Boolean);
  const [, name, when] = /\/(refused-key|no-credit)(-later|-then-feature)?$/.exec(site ?? '') ?? [];
  const again = texts.filter((text) => text.includes('stopped before its end')).length;
  if (!name || tools.length === 0 || again > (when === '-then-feature' ? 1 : 0)) return null;
  const wrote = messages.flatMap(blocksOf).some((block) => block.type === 'tool_use' && block.name === 'Write');
  if (when === '-later' && !wrote) return null;
  const [status, type, message] = BRAIN_REFUSALS[again > 0 ? 'feature' : name];
  return { status, body: { type: 'error', error: { type, message } } };
}

/** The content block the model "writes" for a request. Claude Code can add messages of its own after the person's. */
function reply({ messages = [], tools = [], system }) {
  const brain = process.env.CLOUD === '1' ? cloudBrainStep({ messages, tools, system }) : brainStep({ messages, tools });
  if (brain) return brain;
  const title = titleStep({ messages, tools, system });
  if (title) return title;
  const rule = ruleDraftStep({ messages, tools, system });
  if (rule) return rule;
  const job = jobStep({ messages, tools });
  if (job) return job;
  const several = callsStep({ messages, tools });
  if (several) return several;
  const fresh = messages.slice(messages.findLastIndex(({ role }) => role === 'assistant') + 1);
  const images = fresh.flatMap(blocksOf).filter(({ type }) => type === 'image');
  // Its type and its size say that the model got the picture itself.
  if (images.length > 0)
    return {
      type: 'text',
      text: `The fake model sees: ${images.map(({ source }) => `${source.media_type}, ${Buffer.from(source.data ?? '', 'base64').length} bytes`).join('; ')}`,
    };
  // The last of the two counts: after a command that was stopped, its result comes together with the next message.
  for (const block of fresh.flatMap(({ content }) => (Array.isArray(content) ? content : [{ type: 'text', text: content }])).reverse()) {
    if (block.type === 'tool_result')
      return { type: 'text', text: `The tool said: ${typeof block.content === 'string' ? block.content : JSON.stringify(block.content)}` };
    const call = /call:([A-Za-z0-9+/=]+)/.exec(block.text ?? '')?.[1];
    if (call && tools.length > 0)
      return { type: 'tool_use', id: `toolu_${Date.now()}`, ...JSON.parse(Buffer.from(call, 'base64').toString('utf8')) };
    // The note under a message about a record of Madison names the tool that reads it (packages/chat-tools/src/tokens.ts): do as it says.
    const [, name, ref] = /read it with `(mcp__madison__read_records)` \(`ref`: `([a-z]+\/[0-9a-f]{24})`\)/.exec(block.text ?? '') ?? [];
    if (name && tools.length > 0) return { type: 'tool_use', id: `toolu_${Date.now()}`, name, input: { ref } };
  }
  const named = [...JSON.stringify(fresh).matchAll(/- (?:Command|Reference) ([/@][\w./-]*\w)/g)].map(([, name]) => name);
  if (named.length > 0) return { type: 'text', text: `The fake model was pointed to: ${named.join(', ')}` };
  return { type: 'text', text: ANSWER };
}

/** What Google answers when a key has used all its calls of the day to a model: the CLI reads the day from the name of the limit. */
const usedUpToday = (model) => ({
  error: {
    code: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.',
    status: 'RESOURCE_EXHAUSTED',
    details: [
      {
        '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
        violations: [
          {
            quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
            quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
            quotaDimensions: { location: 'global', model },
            quotaValue: '20',
          },
        ],
      },
    ],
  },
});

const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  const { pathname } = new URL(request.url ?? '/', 'http://fake');
  const json = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (pathname === '/health') return json(200, { ok: true });
  console.log(`${request.method} ${pathname}`);
  if (request.method === 'GET' && pathname === '/v1/models') {
    const key = String(request.headers['x-api-key'] ?? request.headers.authorization ?? '');
    if (!key || key.includes('wrong'))
      return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid API key' } });
    return json(200, { data: [{ type: 'model', id: 'claude-fake', display_name: 'Fake' }], has_more: false });
  }
  if (request.method === 'GET' && pathname === '/v1beta/models') {
    const key = String(request.headers['x-goog-api-key'] ?? '');
    if (!key || key.includes('wrong'))
      // As Google answers: the reason is in the details (madison reads only that word).
      return json(400, {
        error: {
          code: 400,
          message: 'API key not valid. Please pass a valid API key.',
          status: 'INVALID_ARGUMENT',
          details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
        },
      });
    return json(200, { models: [{ name: 'models/gemini-fake', displayName: 'Fake' }] });
  }
  const gemini = /^\/v1beta\/models\/([\w.-]+):(generateContent|streamGenerateContent)$/.exec(pathname);
  if (request.method === 'POST' && gemini) {
    const [, model, call] = gemini;
    const key = String(request.headers['x-goog-api-key'] ?? '');
    // A key with `UsedUpAll` has no calls left today to any model, one with `UsedUpFirst` none to Gemini 3.8 Flash.
    const usedUp = key.includes('UsedUpAll') || (key.includes('UsedUpFirst') && model === 'gemini-3.8-flash');
    // `read-first` in the message: the calls end only after one tool, which reads a file. The instructions and the tools name the same
    // words, so only the conversation counts.
    const parts = (JSON.parse(body).contents ?? []).flatMap((content) => content.parts ?? []);
    const asked = parts.some((part) => part.text?.includes('read-first'));
    const reads = call === 'streamGenerateContent' && asked && !parts.some((part) => part.functionResponse);
    if (usedUp && !reads) return json(429, usedUpToday(model));
    const part = reads ? { functionCall: { name: 'read_file', args: { file_path: 'notes.md' } } } : { text: GEMINI_ANSWER };
    const answer = {
      candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    };
    if (call === 'generateContent') return json(200, answer);
    return response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: ${JSON.stringify(answer)}\r\n\r\n`);
  }
  if (request.method !== 'POST' || pathname !== '/v1/messages')
    return json(404, { type: 'error', error: { type: 'not_found_error', message: `The fake model has no ${request.method} ${pathname}` } });
  if (String(request.headers['x-api-key'] ?? '').includes('revoked'))
    return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });

  const input = JSON.parse(body);
  const refusal = refusalOf(input) ?? brainRefusal(input);
  if (refusal) return json(refusal.status, refusal.body);
  const wait = (input.messages ?? [])
    .slice(-1)
    .flatMap(blocksOf)
    .map((block) => /\bwait:(\d{1,3})\b/.exec(block.text ?? '')?.[1])
    .find(Boolean);
  if (wait) await new Promise((resolve) => setTimeout(resolve, Number(wait) * 1000));
  if (response.destroyed) return;
  const block = reply(input);
  const message = {
    id: `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: input.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  const stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
  if (!input.stream) return json(200, { ...message, content: [block], stop_reason: stop });

  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message });
  send('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
  send('content_block_delta', {
    index: 0,
    delta:
      block.type === 'text'
        ? { type: 'text_delta', text: block.text }
        : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
  });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  send('message_stop', {});
  response.end();
});
const port = Number(process.env.PORT ?? 4020);
server.listen(port, '0.0.0.0', () => console.log(`Fake model on port ${port}`));
