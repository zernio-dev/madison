// A job's structured output on each CLI, as madison-agentd runs a job: Claude Code's --json-schema, Codex's
// --output-schema with the job's note, and for Gemini (no structured output) the note and the JSON instructions before
// the prompt, with the same words as apps/server (runtime/job-answer.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CODEX_JOB_NOTE, GEMINI_JOB_NOTE, jsonInstructions } from '../../../apps/server/src/runtime/job-answer.ts';
import { cliRun, jobAnswer, jobMessage, parseLine } from '../src/cli.ts';

const SCHEMA = { type: 'object', properties: { said: { type: 'string' } }, required: ['said'], additionalProperties: false };
const base = { runPath: '/t/abc', resume: null, newSessionId: 'sess-new' };

test('Claude Code gets the result schema as --json-schema, and its answer is the result line structured_output', () => {
  const run = cliRun({ ...base, provider: 'claude', resultSchema: SCHEMA });
  assert.equal(run.argv[run.argv.indexOf('--json-schema') + 1], JSON.stringify(SCHEMA));
  assert.ok(!cliRun({ ...base, provider: 'claude' }).argv.includes('--json-schema'), 'a chat has no schema');
  const event = parseLine(
    'claude',
    JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', structured_output: { said: 'x' } }),
  );
  assert.deepEqual(event?.structured, { said: 'x' });
  assert.deepEqual(jobAnswer('claude', { structured: { said: 'x' }, texts: ['words'] }), { said: 'x' });
  assert.equal(jobAnswer('claude', { structured: undefined, texts: ['{"said":"x"}'] }), null);
});

test('Codex gets the schema file as --output-schema and the job note as developer instructions', () => {
  const run = cliRun({ ...base, provider: 'codex', resultSchema: SCHEMA });
  const file = run.argv[run.argv.indexOf('--output-schema') + 1]!;
  assert.deepEqual(run.files, [{ path: file, content: JSON.stringify(SCHEMA) }]);
  assert.ok(run.argv.includes(`developer_instructions=${JSON.stringify(CODEX_JOB_NOTE)}`));
  // The flags come before the prompt's `-`.
  assert.ok(run.argv.indexOf('--output-schema') < run.argv.indexOf('-'));
  const chat = cliRun({ ...base, provider: 'codex' });
  assert.ok(!chat.argv.includes('--output-schema') && chat.files.length === 0, 'a chat has no schema');
  assert.deepEqual(jobAnswer('codex', { structured: undefined, texts: ['thinking', '{"said":"x"}'] }), { said: 'x' });
  assert.equal(jobAnswer('codex', { structured: undefined, texts: ['not json'] }), null);
  assert.equal(jobAnswer('codex', { structured: undefined, texts: [] }), null);
});

test('Gemini has no structured output: its message starts with the job note and the JSON instructions', () => {
  const run = cliRun({ ...base, provider: 'gemini', resultSchema: SCHEMA });
  assert.ok(!run.argv.some((a) => a.includes('schema')));
  assert.equal(jobMessage('gemini', 'Check the ads.', SCHEMA), `${GEMINI_JOB_NOTE}\n\n${jsonInstructions(SCHEMA)}\n\nCheck the ads.`);
  assert.equal(jobMessage('claude', 'Check the ads.', SCHEMA), 'Check the ads.');
  assert.equal(jobMessage('codex', 'Check the ads.', SCHEMA), 'Check the ads.');
  assert.deepEqual(jobAnswer('gemini', { structured: undefined, texts: ['Here:', '```json\n{"said":"x"}\n```'] }), { said: 'x' });
  assert.equal(jobAnswer('gemini', { structured: undefined, texts: ['no json'] }), null);
  // Gemini's stream-json sends the answer in pieces that can split the JSON anywhere.
  const pieces = [
    JSON.stringify({ type: 'message', role: 'assistant', content: '{"sa', delta: true }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'id":"x', delta: true }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'y"}', delta: true }),
  ].map((line) => parseLine('gemini', line)?.text ?? '');
  assert.deepEqual(jobAnswer('gemini', { structured: undefined, texts: pieces }), { said: 'xy' });
});

test("Gemini's settings keep it from reading its working folder, as madison-agentd's: a job's is the brain on R2", () => {
  const run = cliRun({ ...base, provider: 'gemini' });
  const modelOf = ({ argv }: { argv: string[] }) => argv[argv.indexOf('--model') + 1];
  // Named also when nobody chose one, so the CLI does not choose a Pro model; a chosen one stays.
  assert.equal(modelOf(run), 'gemini-3.8-flash');
  assert.equal(modelOf(cliRun({ ...base, provider: 'gemini', model: 'gemini-3.1-pro-preview' })), 'gemini-3.1-pro-preview');
  const settings = JSON.parse(run.files.find((f) => f.path.endsWith('/.gemini/settings.json'))!.content);
  assert.deepEqual(settings.context, {
    includeDirectoryTree: false,
    discoveryMaxDirs: 0,
    memoryBoundaryMarkers: [],
    loadMemoryFromIncludeDirectories: false,
  });
  assert.ok(settings.mcpServers.zernio.httpUrl);
  // Written before each run with no variable: what another chat left in the saved HOME sets nothing here.
  assert.match(run.files.find((f) => f.path.endsWith('/.gemini/.env'))!.content, /^#[^\n]*\n$/);
});

test("a Gemini chat gets Madison's web_fetch; Gemini's own web tools go by names that never match an MCP tool", () => {
  const chat = JSON.parse(
    cliRun({ ...base, provider: 'gemini', tools: true }).files.find((f) => f.path.endsWith('/.gemini/settings.json'))!.content,
  );
  assert.ok(chat.mcpServers.madison.httpUrl.endsWith('/mcp'));
  // The one side call of the CLI that would go to a Pro model.
  assert.equal(chat.modelConfigs.customAliases['loop-detection-double-check'].modelConfig.model, 'gemini-3.8-flash');
  // The CLI (0.74.1) matches an exclude entry against an MCP tool's plain name too: `web_fetch` would hide Madison's.
  assert.deepEqual(chat.tools.exclude, ['WebFetchTool', 'google_web_search']);
  assert.ok(!chat.tools.exclude.includes('web_fetch'));
  const job = JSON.parse(cliRun({ ...base, provider: 'gemini' }).files.find((f) => f.path.endsWith('/.gemini/settings.json'))!.content);
  assert.equal(job.mcpServers.madison, undefined);
  // A person waits for a chat: fewer tries of a call, beside the other settings. A job keeps the usual number.
  assert.deepEqual(chat.general, { ...job.general, maxAttempts: 3 });
  assert.equal(job.general.maxAttempts, undefined);
});

test('the images of a message reach each CLI in its own way, also in a chat that goes on', () => {
  const images = [
    { mediaType: 'image/png', base64: 'QQ==' },
    { mediaType: 'image/jpeg', base64: 'Qg==' },
  ];
  const paths = ['/workspace/images/1.png', '/workspace/images/2.jpg'];
  for (const resume of [null, 'sess-old']) {
    const claude = cliRun({ ...base, resume, provider: 'claude', images });
    const content = JSON.parse(claude.input!('Look')).message.content as { type: string }[];
    assert.deepEqual(
      content.map(({ type }) => type),
      ['image', 'image', 'text'],
    );
    assert.equal(claude.files.length, 0);

    const codex = cliRun({ ...base, resume, provider: 'codex', images });
    assert.deepEqual(
      codex.argv.filter((a) => a.startsWith('--image=')),
      paths.map((path) => `--image=${path}`),
    );
    // The session's id and the prompt's `-` come last.
    assert.deepEqual(codex.argv.slice(-2), resume ? [resume, '-'] : [`--image=${paths[1]}`, '-']);
    assert.deepEqual(
      codex.files.map(({ path, content: data, base64 }) => [path, data, base64]),
      [
        [paths[0], 'QQ==', true],
        [paths[1], 'Qg==', true],
      ],
    );

    const gemini = cliRun({ ...base, resume, provider: 'gemini', images });
    assert.ok(gemini.input!('Look').includes(paths.join(', ')) && gemini.input!('Look').endsWith('\n\nLook'));
    assert.ok(paths.every((path) => gemini.files.some((file) => file.path === path && file.base64)));
  }
  for (const provider of ['claude', 'codex', 'gemini'] as const) assert.equal(cliRun({ ...base, provider }).input, undefined);
});

test('a session id that is no plain word is left out: it goes into the next command line', () => {
  const claude = (id: unknown) => parseLine('claude', JSON.stringify({ type: 'system', subtype: 'init', session_id: id }))?.sessionId;
  assert.equal(claude('0b9d3c1e-6a52-4a53-9d8e-3f2f3a4b5c6d'), '0b9d3c1e-6a52-4a53-9d8e-3f2f3a4b5c6d');
  for (const id of ['--help', '-c x=1', 'a b', '', 'a'.repeat(101), 7]) assert.equal(claude(id), undefined, String(id));
  assert.equal(parseLine('codex', JSON.stringify({ type: 'thread.started', thread_id: '-cmodel=x' }))?.sessionId, undefined);
  assert.equal(parseLine('gemini', JSON.stringify({ type: 'init', session_id: '--yolo' }))?.sessionId, undefined);
});
