// The two short model calls of the workspace object: the title of a new chat, and a rule from a person's words. They go
// through the hook as a CLI's calls do, with the workspace's key and its tokens per day, and start no sandbox.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Limiter, Provider } from '../src/ports.ts';
import { harness, WS } from './fakes.ts';

/** The provider's answer with this text, in its own shape. */
const said = (provider: Provider, text: string): Response =>
  Response.json(
    provider === 'claude'
      ? {
          content: [
            { type: 'thinking', thinking: 'hm' },
            { type: 'text', text },
          ],
          usage: { input_tokens: 100, output_tokens: 20 },
        }
      : provider === 'codex'
        ? {
            output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text }] }],
            usage: { input_tokens: 100, output_tokens: 20 },
          }
        : {
            candidates: [{ content: { parts: [{ text: 'hm', thought: true }, { text }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
          },
  );
const RULE = {
  why: 'Spend is high.',
  customerId: 'other',
  name: 'Spend twice the usual',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'today', op: '>', value: 2, compareTo: 'usual' }],
};
const words = { text: 'Tell me when a campaign spends twice its usual', customerId: '123', context: { platform: 'google' } };

for (const [provider, path, key] of [
  ['claude', '/anthropic/v1/messages', 'x-api-key'],
  ['codex', '/openai/v1/responses', 'authorization'],
  ['gemini', ':generateContent', 'x-goog-api-key'],
] as const)
  test(`${provider}: a title and a rule from words, each one call with the workspace's key and no sandbox`, async () => {
    const h = harness({ deps: { modelChoice: async () => ({ provider, model: null }) } });
    h.upstream.answer = () => said(provider, '"Meta CPA jump."');
    assert.deepEqual(await h.workspace.writeTitle({ text: 'Why did Meta CPA jump?' }), { ok: true, title: 'Meta CPA jump' });
    h.upstream.answer = () => said(provider, `\`\`\`json\n${JSON.stringify({ rule: RULE, problem: null })}\n\`\`\``);
    const answer = await h.workspace.draftRule(words);
    // The account is the one the person chose, whatever the model wrote.
    assert.ok(answer.ok && answer.draft.rule);
    assert.deepEqual([answer.draft.rule.customerId, answer.draft.rule.name], ['123', RULE.name]);
    h.upstream.answer = () => said(provider, JSON.stringify({ rule: null, problem: 'Madison cannot watch reach.' }));
    assert.deepEqual(await h.workspace.draftRule(words), { ok: true, draft: { rule: null, problem: 'Madison cannot watch reach.' } });
    assert.equal(h.upstream.got.length, 3);
    for (const call of h.upstream.got) {
      assert.ok(call.url.includes(path), call.url);
      assert.ok(call.headers[key]!.includes('model-key-of-test'));
    }
    assert.match(h.upstream.got[0]!.body, /<message>\\nWhy did Meta CPA jump\?\\n<\/message>/);
    assert.match(h.upstream.got[1]!.body, /<words>\\nTell me when a campaign/);
    assert.deepEqual(h.container.starts, []);
  });

test("the day's tokens, a missing key and a wrong answer end in a plain line, and a call's address is closed after it", async () => {
  const counted: number[] = [];
  let allowed = true;
  const limiter: Limiter = {
    allow: async () => ({ ok: true }),
    canCallModel: async () => (allowed ? { ok: true } : { ok: false, message: 'This workspace used its model tokens for today.' }),
    recordTokens: async (ws, tokens) => {
      assert.equal(ws, WS);
      counted.push(tokens);
    },
  };
  let withKey = true;
  const secrets = { modelKey: async () => (withKey ? 'model-key-of-test' : null), zernioToken: async () => null };
  const h = harness({ limiter, secrets });
  h.upstream.answer = () => said('claude', 'Not JSON');
  const failed = await h.workspace.draftRule(words);
  assert.ok(!failed.ok && failed.status === 503 && /could not write this rule now/.test(failed.message));
  await h.settle();
  assert.deepEqual(counted, [120]);
  h.upstream.answer = () => new Response('overloaded', { status: 529 });
  const down = await h.workspace.draftRule(words);
  assert.ok(
    !down.ok && down.status === 409 && /^Anthropic is busy now\. .* You can also fill in the form\.$/.test(down.message),
    JSON.stringify(down),
  );

  h.upstream.answer = () => new Response('no', { status: 401 });
  const key = await h.workspace.draftRule(words);
  assert.ok(!key.ok && key.status === 409);
  assert.equal(
    key.message,
    'Anthropic refused the key that Madison uses. The owner can change it in Settings. You can also fill in the form.',
  );

  // Refused by Madison's own hook, which has no text for the person: not the provider's key.
  const unset = harness({ limiter, secrets, gatewayToken: '' });
  const own = await unset.workspace.draftRule(words);
  assert.ok(!own.ok && own.status === 503 && /could not write this rule now/.test(own.message), JSON.stringify(own));

  allowed = false;
  const over = await h.workspace.draftRule(words);
  assert.ok(!over.ok && over.status === 409 && over.message.startsWith('This workspace used its model tokens for today.'));
  withKey = false;
  const none = await h.workspace.draftRule(words);
  assert.ok(
    !none.ok && none.message === 'Madison has no Anthropic API key yet. The owner can add it in Settings. You can also fill in the form.',
  );
  assert.equal((await h.workspace.writeTitle({ text: 'Hi' })).ok, false);
  for (const bad of ['', ' ', 'x'.repeat(5000)]) {
    const refused = [await h.workspace.writeTitle({ text: bad }), await h.workspace.draftRule({ ...words, text: bad })];
    for (const answer of refused) assert.ok(!answer.ok && answer.status === 400);
  }
  const token = /\/t\/([0-9a-f]{64})/.exec(`/t/${'1'.padStart(64, '0')}`)![1]!;
  assert.equal(await h.workspace.scopeOf(token), null);
});
