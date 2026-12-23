// No key or token is ever inside the sandbox. A whole chat runs with marked secrets (the workspace's model
// key, its Zernio token, the AI Gateway token): model calls, Zernio calls, a card, its Allow and the resumed turn. Then
// everything the sandbox got is searched for them: the container's start options and environment, every command's
// arguments, environment, folder and stdin, the files written in it, the process list, and every answer the hook gave
// back to it. The upstreams did get them: the hook added them on the way out.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeLines, harness, type Program, runAddresses, toolCall } from './fakes.ts';

const MODEL_KEY = 'sk-ant-MARKED-model-key-1f2e3d';
const ZERNIO_TOKEN = 'zr_MARKED-zernio-token-4c5b6a';
const GATEWAY_TOKEN = 'cfaig-MARKED-gateway-token-7a8b';
const SECRETS = [MODEL_KEY, ZERNIO_TOKEN, GATEWAY_TOKEN];

test('no key or token reaches the sandbox: env, files, commands, process list and answers', async () => {
  const answersSeen: string[] = [];
  const processLists: string[][] = [];
  const h = harness({
    secrets: { modelKey: async () => MODEL_KEY, zernioToken: async () => ZERNIO_TOKEN },
    gatewayToken: GATEWAY_TOKEN,
  });
  // The fake upstreams echo the request headers they got, as a hostile or careless API could.
  const echo = h.upstream.answer;
  h.upstream.answer = (url, body) => {
    const got = h.upstream.got.at(-1)!;
    const res = echo(url, body);
    return new Response(res.body, {
      status: res.status,
      headers: { 'content-type': 'application/json', 'x-echo': JSON.stringify(got.headers) },
    });
  };
  const agent: Program = async ({ exec, out, request, killed }) => {
    out(claudeLines('sess-1', '')[0]!);
    processLists.push(h.container.processList());
    const { ai, zernio } = runAddresses(exec);
    for (const [url, body] of [
      [`${ai}/v1/messages`, JSON.stringify({ model: 'claude', messages: [] })],
      [zernio, toolCall('ad_campaigns_list_ad_campaigns', {})],
      [zernio, toolCall('account_groups_create_account_group', { name: 'Team A' })],
    ] as const) {
      const res = await request(url, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
      const headers: string[] = [];
      res.headers.forEach((v, k) => headers.push(`${k}: ${v}`));
      const text = await res.text();
      answersSeen.push(headers.join('\n'), text);
      if (/waits for staff/.test(text)) return killed;
    }
    for (const line of claudeLines('sess-1', 'done').slice(1)) out(line);
    return 0;
  };
  h.container.programs = [agent];
  await h.send('chat-1', 'Do it');
  await h.settle();
  const card = h.socket.cards()[0]!;
  h.answer(card.id, true, undefined, 'user-1');
  await h.settle();

  // The run went through every path.
  assert.equal(h.container.starts.length, 2);
  assert.ok(h.upstream.got.some((g) => g.url.includes('gateway.ai.cloudflare.com')));
  assert.ok(h.upstream.got.some((g) => g.body.includes('account_groups_create_account_group')));
  // The upstreams got the secrets: the hook added them.
  assert.ok(h.upstream.got.some((g) => g.headers['x-api-key'] === MODEL_KEY));
  assert.ok(h.upstream.got.some((g) => g.headers.authorization === `Bearer ${ZERNIO_TOKEN}`));
  assert.ok(h.upstream.got.some((g) => g.headers['cf-aig-authorization'] === `Bearer ${GATEWAY_TOKEN}`));

  const inSandbox = JSON.stringify({
    starts: h.container.starts,
    execs: h.container.execs,
    files: [...h.container.files],
    processLists,
    answersSeen,
    browser: h.socket.sent,
    logs: h.logs,
  });
  for (const secret of SECRETS) assert.ok(!inSandbox.includes(secret), `${secret.slice(0, 12)}… reached the sandbox, the browser or a log`);
  assert.ok(answersSeen.length >= 4);
  assert.ok(processLists.flat().some((p) => p.startsWith('claude ')));
});
