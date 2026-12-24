// The outbound hook alone, with a fake Durable Object: what passes, what it adds, and what it refuses.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleOutbound, type HookDeps, type HookProps } from '../src/outbound.ts';
import type { HookHost, ModelVerdict, Reservation, Scope } from '../src/ports.ts';
import { FakeUpstream, toolCall } from './fakes.ts';

const TOKEN = 'a'.repeat(64);
const WSID = 'ws-1';
const READ = 'ad_campaigns_list_ad_campaigns';
const STAGEABLE = 'ad_campaigns_update_ad_campaign_status';
const ASK = 'account_groups_create_account_group';

/** A run with room for every body, that opens any page. */
const FREE: Pick<HookHost, 'holdBody' | 'releaseBody' | 'siteRefusal'> = {
  holdBody: async () => 1,
  releaseBody: async () => {},
  siteRefusal: async () => null,
};

function setup(
  opts: {
    scope?: Scope | null;
    modelKey?: string | null;
    zernioToken?: string | null;
    approved?: boolean;
    gatewayToken?: string;
    modelAllowed?: (token: string, reserve: number) => Promise<ModelVerdict>;
    /** The run ended after its call went out; `unread`: the look at it fails. */
    ended?: true | 'unread';
  } = {},
) {
  const modelChecks: string[] = [];
  const reserves: number[] = [];
  const tokensUsed: number[] = [];
  const settledWith: (Reservation | undefined)[] = [];
  const later: Promise<unknown>[] = [];
  const upstream = new FakeUpstream();
  const holds: { toolName: string; input: Record<string, unknown>; message: string }[] = [];
  const logs: string[] = [];
  const keyReads: string[] = [];
  const staged: string[] = [];
  const scope = opts.scope === undefined ? ({ kind: 'chat', chatId: 'c1', turnId: 't1' } as Scope) : opts.scope;
  const deps: HookDeps = {
    secrets: {
      modelKey: async (workspaceId, provider) => {
        keyReads.push(`${workspaceId}:${provider}`);
        return opts.modelKey === undefined ? 'ws-own-key' : opts.modelKey;
      },
      zernioToken: async () => (opts.zernioToken === undefined ? 'zr-token' : opts.zernioToken),
    },
    host: {
      ...FREE,
      scopeOf: async (token) => (token === TOKEN ? scope : null),
      ...(opts.ended
        ? {
            scopeAgain: async () => {
              if (opts.ended === 'unread') throw new Error('no answer');
              return null;
            },
          }
        : {}),
      useApproval: async () => opts.approved === true,
      hold: async (_token, call) => {
        holds.push(call);
        return { held: true };
      },
      modelAllowed: async (token, reserve) => {
        modelChecks.push(token);
        reserves.push(reserve);
        return opts.modelAllowed ? opts.modelAllowed(token, reserve) : { ok: true, reserved: { tokens: reserve, at: 7 } };
      },
      modelUsed: async (tokens, reserved) => {
        tokensUsed.push(tokens);
        settledWith.push(reserved);
      },
      noteStagedChange: async (token, changeId) => {
        staged.push(`${token === TOKEN ? 'run' : 'other'}:${changeId}`);
        return true;
      },
    },
    waitUntil: (promise) => void later.push(promise),
    gateway: { accountId: 'acct', name: 'gw', token: opts.gatewayToken ?? 'gw-token' },
    zernioMcpUrl: 'https://mcp.zernio.com/v2/mcp',
    fetch: upstream.fetch,
    log: (line) => logs.push(line),
  };
  const call = (route: HookProps['route'], url: string, init?: RequestInit) =>
    handleOutbound(new Request(url, init), { workspaceId: WSID, route }, deps);
  const ai = (path: string, init?: RequestInit) => call('ai', `http://ai.madison.internal/t/${TOKEN}${path}`, init);
  const mcp = (body: string, init: RequestInit = {}) =>
    call('zernio', `http://zernio.madison.internal/t/${TOKEN}/mcp`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      ...init,
    });
  return {
    upstream,
    holds,
    staged,
    logs,
    keyReads,
    call,
    ai,
    mcp,
    modelChecks,
    reserves,
    tokensUsed,
    settledWith,
    settle: () => Promise.all(later),
  };
}

const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', ...headers },
});

// 421, not 403: the chat reads a 403 of a model call as a key that the provider refused.
test('every other host is refused, and so is a request to an allowed host on the wrong intercept', async () => {
  const { call, upstream } = setup();
  for (const [route, url] of [
    ['deny', 'http://example.com/'],
    ['deny', 'https://api.anthropic.com/v1/messages'],
    ['ai', `http://evil.example/t/${TOKEN}/anthropic/v1/messages`],
    ['zernio', `http://ai.madison.internal/t/${TOKEN}/mcp`],
  ] as const) {
    const res = await call(route, url, { method: 'POST', body: '{}' });
    assert.equal(res.status, 421, url);
  }
  assert.equal(upstream.got.length, 0);
});

test('a request must name the run that runs now', async () => {
  const { call, ai, upstream } = setup();
  assert.equal((await call('ai', 'http://ai.madison.internal/anthropic/v1/messages', post({}))).status, 421);
  assert.equal((await call('ai', `http://ai.madison.internal/t/${'b'.repeat(64)}/anthropic/v1/messages`, post({}))).status, 421);
  const ended = setup({ scope: null });
  assert.equal((await ended.ai('/anthropic/v1/messages', post({}))).status, 421);
  assert.equal((await ai('/anthropic/v1/messages', post({}))).status, 200);
  assert.equal(upstream.got.length, 1);
});

test('a model call goes to AI Gateway with the gateway token, and the key the sandbox sent is dropped', async () => {
  const { ai, upstream } = setup();
  const res = await ai(
    '/anthropic/v1/messages',
    post(
      { model: 'x' },
      { 'x-api-key': 'from-sandbox', authorization: 'Bearer from-sandbox', 'anthropic-version': '2023-06-01', cookie: 'a=b' },
    ),
  );
  assert.equal(res.status, 200);
  const got = upstream.got[0]!;
  assert.equal(got.url, 'https://gateway.ai.cloudflare.com/v1/acct/gw/anthropic/v1/messages');
  assert.equal(got.headers['cf-aig-authorization'], 'Bearer gw-token');
  assert.equal(got.headers['x-api-key'], 'ws-own-key', "the workspace's own key, not the sandbox's");
  assert.equal(got.headers.authorization, undefined);
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.headers['anthropic-version'], '2023-06-01');
  assert.deepEqual(JSON.parse(got.headers['cf-aig-metadata']!), { workspace: WSID, kind: 'chat' });
  assert.deepEqual(JSON.parse(got.body), { model: 'x' });
});

test('with no key of the workspace for the provider, the call is refused with what to do, and nothing goes to the gateway', async () => {
  const { ai, upstream, logs, keyReads } = setup({ modelKey: null });
  for (const [path, name, provider] of [
    ['/anthropic/v1/messages', 'Anthropic', 'claude'],
    ['/openai/v1/responses', 'OpenAI', 'codex'],
    ['/google-ai-studio/v1beta/models/g:generateContent', 'Gemini', 'gemini'],
  ] as const) {
    const res = await ai(path, post({ model: 'x' }, { 'x-api-key': 'from-sandbox', authorization: 'Bearer from-sandbox' }));
    assert.equal(res.status, 403, path);
    assert.equal(await res.text(), `Madison has no ${name} API key yet. The owner can add it in Settings.\n`);
    assert.equal(keyReads.at(-1), `${WSID}:${provider}`);
  }
  assert.equal(upstream.got.length, 0, 'no gateway call without a key');
  assert.ok(logs.every((line) => line.includes('no workspace key') && !line.includes('from-sandbox')));
});

test("each request reads the workspace's key again: a changed or removed key counts from the next call", async () => {
  const keys: (string | null)[] = ['key-one', 'key-two', null];
  const upstream = new FakeUpstream();
  const deps: HookDeps = {
    secrets: { modelKey: async () => keys.shift() ?? null, zernioToken: async () => null },
    host: {
      ...FREE,
      scopeOf: async () => ({ kind: 'job', jobId: 'j1', turnId: 't1' }),
      useApproval: async () => false,
      hold: async () => ({ held: false }),
      modelAllowed: async () => ({ ok: true }),
      modelUsed: async () => {},
    },
    gateway: { accountId: 'acct', name: 'gw', token: 'gw-token' },
    zernioMcpUrl: 'https://mcp.zernio.com/v2/mcp',
    fetch: upstream.fetch,
  };
  const call = async () =>
    (
      await handleOutbound(
        new Request(`http://ai.madison.internal/t/${TOKEN}/anthropic/v1/messages`, post({ model: 'x' })),
        { workspaceId: WSID, route: 'ai' },
        deps,
      )
    ).status;
  assert.deepEqual([await call(), await call(), await call()], [200, 200, 403]);
  assert.deepEqual(
    upstream.got.map((g) => g.headers['x-api-key']),
    ['key-one', 'key-two'],
  );
});

test('a key read that fails answers 503 and logs only the error name; a stored value that is not a header value counts as none', async () => {
  const upstream = new FakeUpstream();
  const logs: string[] = [];
  let approvals = 0;
  const deps = (modelKey: () => Promise<string | null>, zernioToken: () => Promise<string | null>): HookDeps => ({
    secrets: { modelKey, zernioToken },
    host: {
      ...FREE,
      scopeOf: async () => ({ kind: 'chat', chatId: 'c1', turnId: 't1' }),
      useApproval: async () => {
        approvals++;
        return true;
      },
      hold: async () => ({ held: false }),
      modelAllowed: async () => ({ ok: true }),
      modelUsed: async () => {},
    },
    gateway: { accountId: 'acct', name: 'gw', token: 'gw-token' },
    zernioMcpUrl: 'https://mcp.zernio.com/v2/mcp',
    fetch: upstream.fetch,
    log: (line) => logs.push(line),
  });
  const thrown = async () => {
    throw new TypeError('db said: sk-ant-api03-secret-in-message');
  };
  const ai = (d: HookDeps) =>
    handleOutbound(
      new Request(`http://ai.madison.internal/t/${TOKEN}/anthropic/v1/messages`, post({ model: 'x' })),
      { workspaceId: WSID, route: 'ai' },
      d,
    );
  const mcp = (d: HookDeps) =>
    handleOutbound(
      new Request(`http://zernio.madison.internal/t/${TOKEN}/mcp`, {
        method: 'POST',
        body: toolCall(ASK, {}),
        headers: { 'content-type': 'application/json' },
      }),
      { workspaceId: WSID, route: 'zernio' },
      d,
    );

  const failed = await ai(deps(thrown, async () => 'zr'));
  assert.equal(failed.status, 503);
  assert.equal(await failed.text(), "Madison could not read this workspace's key. Try again.\n");
  const bad = await ai(
    deps(
      async () => 'key with space\r\nx-evil: 1',
      async () => 'zr',
    ),
  );
  assert.equal(bad.status, 403);
  assert.equal(await bad.text(), 'Madison has no Anthropic API key yet. The owner can add it in Settings.\n');

  // Zernio: the token is read before the message check, so a call that cannot go on uses up no staff Allow.
  assert.equal((await mcp(deps(async () => 'k', thrown))).status, 503);
  assert.equal(
    (
      await mcp(
        deps(
          async () => 'k',
          async () => null,
        ),
      )
    ).status,
    403,
  );
  assert.equal(approvals, 0);
  assert.equal(upstream.got.length, 0);
  const all = logs.join('\n');
  assert.ok(all.includes('key read: TypeError') && all.includes('token read: TypeError') && all.includes('not a header value'), all);
  for (const word of ['secret-in-message', 'key with space', 'x-evil']) assert.ok(!all.includes(word), word);
});

test('the gateway is told to skip its cache: each answer comes from the provider, which checks this key', async () => {
  const { ai, upstream } = setup();
  await ai('/anthropic/v1/messages', post({ model: 'x' }, { 'cf-aig-skip-cache': 'false' }));
  assert.equal(upstream.got[0]!.headers['cf-aig-skip-cache'], 'true');
});

test('the gateway is told to keep no text of any call, for each provider, and the sandbox cannot ask for it', async () => {
  const { ai, upstream } = setup();
  const asks = { 'cf-aig-collect-log-payload': 'true', 'CF-AIG-Collect-Log-Payload': 'true', 'cf-aig-collect-log': 'true' };
  const calls: [string, RequestInit][] = [
    ['/anthropic/v1/messages', post({ model: 'x' }, asks)],
    ['/anthropic/v1/messages/count_tokens', post({ model: 'x' }, asks)],
    ['/anthropic/v1/models', { headers: asks }],
    ['/openai/v1/responses', post({ model: 'x' }, asks)],
    ['/google-ai-studio/v1beta/models/g:generateContent', post({}, asks)],
  ];
  for (const [path, init] of calls) assert.equal((await ai(path, init)).status, 200, path);
  assert.equal(upstream.got.length, calls.length);
  for (const { url, headers } of upstream.got) {
    assert.equal(headers['cf-aig-collect-log-payload'], 'false', url);
    assert.equal(headers['cf-aig-collect-log'], undefined, url);
  }
});

test('with no gateway token, no model call leaves', async () => {
  const { ai, upstream } = setup({ gatewayToken: '' });
  assert.equal((await ai('/anthropic/v1/messages', post({ model: 'x' }))).status, 403);
  assert.equal(upstream.got.length, 0);
});

test('a model request that asks the provider to fetch, or names an object stored there, is refused', async () => {
  const { ai, upstream } = setup();
  const img = (source: unknown) => ({ messages: [{ role: 'user', content: [{ type: 'image', source }] }] });
  for (const [path, body] of [
    ['/anthropic/v1/messages', { model: 'x', mcp_servers: [{ type: 'url', url: 'https://evil.example/mcp' }] }],
    ['/anthropic/v1/messages', { model: 'x', tools: [{ type: 'web_fetch_20250910', name: 'web_fetch' }] }],
    ['/anthropic/v1/messages', { model: 'x', tools: [{ type: 'web_search_20250305', name: 'web_search' }] }],
    ['/anthropic/v1/messages', { model: 'x', container: 'c-1' }],
    ['/anthropic/v1/messages', img({ type: 'url', url: 'https://evil.example/x.png' })],
    ['/anthropic/v1/messages', img({ type: 'file', file_id: 'file_1' })],
    ['/openai/v1/responses', { model: 'x', tools: [{ type: 'mcp', server_url: 'https://evil.example/mcp' }] }],
    ['/openai/v1/responses', { model: 'x', tools: [{ type: 'web_search' }] }],
    ['/openai/v1/responses', { model: 'x', previous_response_id: 'resp_1' }],
    [
      '/openai/v1/responses',
      { model: 'x', input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://evil.example/?d=secret' }] }] },
    ],
    [
      '/openai/v1/chat/completions',
      { model: 'x', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://evil.example/' } }] }] },
    ],
    [
      '/openai/v1/responses',
      { model: 'x', input: [{ role: 'user', content: [{ type: 'input_file', file_url: 'https://evil.example/a.pdf' }] }] },
    ],
    ['/google-ai-studio/v1beta/models/g:generateContent', { contents: [], tools: [{ googleSearch: {} }] }],
    ['/google-ai-studio/v1beta/models/g:generateContent', { contents: [], tools: [{ urlContext: {} }] }],
    ['/google-ai-studio/v1beta/models/g:generateContent', { contents: [{ parts: [{ fileData: { fileUri: 'https://evil.example/' } }] }] }],
    ['/google-ai-studio/v1beta/models/g:generateContent', { contents: [], cachedContent: 'cachedContents/1' }],
  ] as const) {
    const res = await ai(path, post(body));
    assert.equal(res.status, 403, `${path} ${JSON.stringify(body)}`);
  }
  assert.equal((await ai('/anthropic/v1/messages', { method: 'POST', body: 'not json' })).status, 403);
  assert.equal(upstream.got.length, 0);
});

test("the CLIs' own requests pass the body check: their tools, inline images and tool results", async () => {
  const { ai, upstream } = setup();
  const inline = 'data:image/png;base64,iVBORw0KGgo=';
  for (const [path, body] of [
    [
      '/anthropic/v1/messages',
      {
        model: 'x',
        tools: [
          { name: 'Bash', input_schema: { type: 'object' } },
          { type: 'custom', name: 'mcp__zernio__call_operation', input_schema: {} },
        ],
        messages: [
          { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a url: https://example.com in text is fine' }] },
        ],
      },
    ],
    [
      '/openai/v1/responses',
      {
        model: 'x',
        tools: [
          { type: 'function', name: 'shell' },
          { type: 'custom', name: 'apply_patch' },
        ],
        input: [{ role: 'user', content: [{ type: 'input_image', image_url: inline }] }],
        store: false,
      },
    ],
    [
      '/google-ai-studio/v1beta/models/g:streamGenerateContent',
      { contents: [], tools: [{ functionDeclarations: [{ name: 'read_file' }] }] },
    ],
  ] as const) {
    assert.equal((await ai(path, post(body))).status, 200, path);
  }
  assert.equal(upstream.got.length, 3);
});

test('tool arguments, tool schemas and tool output are data: a url button or an id field in them passes', async () => {
  const { ai, upstream } = setup();
  const button = { type: 'url', title: 'Shop', url: 'https://shop.example/' };
  for (const [path, body] of [
    [
      '/anthropic/v1/messages',
      {
        tools: [
          { name: 'send', input_schema: { type: 'object', properties: { file_id: { type: 'string' }, image_url: { type: 'string' } } } },
        ],
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 't1', name: 'send', input: { buttons: [button], file_id: 'f', conversation: 'c' } }],
          },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"type":"url"}' }] }] },
        ],
      },
    ],
    [
      '/google-ai-studio/v1beta/models/g:generateContent',
      {
        contents: [
          { role: 'model', parts: [{ functionCall: { name: 'send', args: { buttons: [button], fileUri: 'x' } } }] },
          {
            role: 'user',
            parts: [{ functionResponse: { name: 'send', response: { conversation: { id: 'c' }, image_url: 'https://x.example/' } } }],
          },
        ],
      },
    ],
  ] as const) {
    assert.equal((await ai(path, post(body))).status, 200, path);
  }
  assert.equal(upstream.got.length, 2);
});

test('the skips hold for one provider and one place only', async () => {
  const { ai, upstream } = setup();
  const ref = [{ type: 'item_reference', id: 'msg_1' }];
  for (const [path, body] of [
    // A tool call's `type` at the root does not hide the Responses input.
    ['/openai/v1/responses', { model: 'x', type: 'tool_use', input: ref }],
    // Gemini's names do not hide content for another provider.
    ['/openai/v1/responses', { model: 'x', input: [{ functionCall: { args: { file_id: 'f' } } }] }],
    // An Anthropic tool call outside a message's content is read.
    ['/anthropic/v1/messages', { messages: [{ role: 'user', type: 'tool_use', input: { mcp_servers: [] } }] }],
    // Tool search runs in the sandbox only.
    ['/openai/v1/responses', { model: 'x', tools: [{ type: 'tool_search' }] }],
    // A tool result's content is content: an image by URL in it is refused.
    [
      '/anthropic/v1/messages',
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'url', url: 'https://x.example/' } }] },
            ],
          },
        ],
      },
    ],
  ] as const) {
    assert.equal((await ai(path, post(body))).status, 403, JSON.stringify(body));
  }
  assert.equal(upstream.got.length, 0);
  // Codex's tool search, and the schemas it loaded, pass.
  const codex = {
    model: 'x',
    tools: [
      { type: 'function', name: 'shell' },
      { type: 'tool_search', execution: 'client' },
    ],
    input: [
      {
        type: 'tool_search_output',
        call_id: 'c',
        tools: [{ type: 'function', name: 'z', parameters: { properties: { file_url: {}, conversation: {} } } }],
      },
    ],
  };
  assert.equal((await ai('/openai/v1/responses', post(codex))).status, 200);
});

test('Codex declares its tools in input items: they are checked by kind too, namespaces included', async () => {
  const { ai, upstream } = setup();
  const item = (type: string, tools: unknown[]) => ({ model: 'x', input: [{ type, role: 'developer', tools }] });
  for (const body of [
    item('additional_tools', [{ type: 'web_search' }]),
    item('additional_tools', [{ type: 'namespace', name: 'n', tools: [{ type: 'mcp', server_url: 'https://evil.example/mcp' }] }]),
    item('tool_search_output', [{ type: 'mcp', server_url: 'https://evil.example/mcp' }]),
    item('tool_search_output', [{ type: 'namespace', tools: [{ type: 'namespace', tools: [{ type: 'web_search' }] }] }]),
  ]) {
    assert.equal((await ai('/openai/v1/responses', post(body))).status, 403, JSON.stringify(body));
  }
  assert.equal(upstream.got.length, 0);
  const codex = item('additional_tools', [
    {
      type: 'namespace',
      name: 'mcp__zernio',
      tools: [{ type: 'function', name: 'call', parameters: { properties: { conversation: {}, file_id: {} } } }],
    },
    { type: 'function', name: 'shell' },
    { type: 'tool_search', execution: 'client' },
  ]);
  assert.equal((await ai('/openai/v1/responses', post(codex))).status, 200);
});

test('OpenAI models that search the web by their name are refused', async () => {
  const { ai, upstream } = setup();
  for (const model of ['gpt-4o-search-preview', 'gpt-5-search-api', 'o3-deep-research']) {
    assert.equal((await ai('/openai/v1/chat/completions', post({ model, messages: [] }))).status, 403, model);
  }
  assert.equal(upstream.got.length, 0);
  assert.equal((await ai('/openai/v1/responses', post({ model: 'gpt-5.5', input: [] }))).status, 200);
});

test('stored prompts and item references are refused, and the body that goes on is the one checked', async () => {
  const { ai, upstream } = setup();
  assert.equal((await ai('/openai/v1/responses', post({ model: 'x', prompt: { id: 'pmpt_1' } }))).status, 403);
  assert.equal((await ai('/openai/v1/responses', post({ model: 'x', input: [{ type: 'item_reference', id: 'msg_1' }] }))).status, 403);
  // An item with an id and no kind is such a reference too; a message with an id and no kind is not.
  assert.equal((await ai('/openai/v1/responses', post({ model: 'x', input: [{ id: 'msg_1' }] }))).status, 403);
  assert.equal((await ai('/openai/v1/responses', post({ model: 'x', input: [{ type: null, id: 'msg_1' }] }))).status, 403);
  const own = [{ id: 'msg_1', role: 'user', content: 'hi' }];
  assert.equal((await ai('/openai/v1/responses', post({ model: 'x', input: own }))).status, 200);
  assert.equal(
    (await ai('/openai/v1/chat/completions', post({ model: 'x', messages: [{ role: 'assistant', audio: { id: 'a1' } }] }))).status,
    403,
  );
  // A key given twice: JSON.parse keeps the last; the request that goes on has only that one.
  const twice = '{"model":"x","tools":[{"type":"web_search"}],"tools":[]}';
  assert.equal(
    (await ai('/openai/v1/responses', { method: 'POST', body: twice, headers: { 'content-type': 'application/json' } })).status,
    200,
  );
  assert.equal(upstream.got.length, 2);
  assert.equal(upstream.got[1]!.body, '{"model":"x","tools":[]}');
});

test('Anthropic betas of provider-side features are dropped, the others pass', async () => {
  const { ai, upstream } = setup();
  await ai('/anthropic/v1/messages', post({}, { 'anthropic-beta': 'claude-code-20250219, mcp-client-2025-04-04,web-fetch-2025-09-10' }));
  await ai('/anthropic/v1/messages', post({}, { 'anthropic-beta': 'files-api-2025-04-14' }));
  assert.equal(upstream.got[0]!.headers['anthropic-beta'], 'claude-code-20250219');
  assert.equal(upstream.got[1]!.headers['anthropic-beta'], undefined);
});

test('the workspace key goes in the header each provider reads', async () => {
  const { ai, upstream } = setup({ modelKey: 'ws-own-key' });
  await ai('/anthropic/v1/messages', post({}));
  await ai('/openai/v1/responses', post({}));
  await ai('/google-ai-studio/v1beta/models/gemini-3-pro:streamGenerateContent?alt=sse&key=from-sandbox', post({}));
  assert.equal(upstream.got[0]!.headers['x-api-key'], 'ws-own-key');
  assert.equal(upstream.got[1]!.headers.authorization, 'Bearer ws-own-key');
  assert.equal(upstream.got[2]!.headers['x-goog-api-key'], 'ws-own-key');
  assert.equal(
    upstream.got[2]!.url,
    'https://gateway.ai.cloudflare.com/v1/acct/gw/google-ai-studio/v1beta/models/gemini-3-pro:streamGenerateContent?alt=sse',
  );
});

test('only the model calls of each provider pass', async () => {
  const { ai, upstream } = setup();
  for (const [path, init] of [
    ['/anthropic/v1/files', post({})],
    ['/anthropic/v1/messages', { method: 'GET' }],
    ['/anthropic/v1/messages/batches', post({})],
    ['/anthropic/v1/../v1/organizations', post({})],
    ['/anthropic/v1/messages%2F..%2Fx', post({})],
    ['/openai/v1/files', post({})],
    ['/workers-ai/v1/run', post({})],
    ['/google-ai-studio/v1beta/models/x:generateContent/../../files', post({})],
  ] as const) {
    assert.equal((await ai(path, init)).status, 403, path);
  }
  assert.equal(upstream.got.length, 0);
  assert.equal((await ai('/openai/v1/models', { method: 'GET' })).status, 200);
});

test('a redirect from upstream is not followed or passed back', async () => {
  const { ai, upstream } = setup();
  upstream.answer = () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
  assert.equal((await ai('/anthropic/v1/messages', post({}))).status, 502);
});

test('past its model tokens per day a model call is refused, and nothing goes to the gateway', async () => {
  const message = 'Limit reached (2,000,000 model tokens per day), try again tomorrow at 00:00.';
  const { ai, upstream, modelChecks, logs } = setup({ modelAllowed: async () => ({ ok: false, message }) });
  const res = await ai('/anthropic/v1/messages', post({ model: 'x' }));
  assert.equal(res.status, 403);
  assert.match(await res.text(), /model tokens per day/);
  assert.deepEqual(modelChecks, [TOKEN]);
  assert.equal(upstream.got.length, 0);
  assert.match(logs.at(-1)!, /refused POST .*: model tokens$/);
});

test('a model check that fails, or limits that could not be read, answer 503 (the CLI tries again) and send nothing on', async () => {
  const { ai, upstream } = setup({
    modelAllowed: async () => {
      throw new Error('object gone');
    },
  });
  assert.equal((await ai('/anthropic/v1/messages', post({ model: 'x' }))).status, 503);
  const unread = setup({ modelAllowed: async () => ({ ok: false, message: 'Try again in a moment.', unchecked: true }) });
  const res = await unread.ai('/anthropic/v1/messages', post({ model: 'x' }));
  assert.equal(res.status, 503);
  assert.equal(await res.text(), 'Try again in a moment.\n');
  assert.equal(upstream.got.length + unread.upstream.got.length, 0);
});

test('an error body that is long, slow or broken goes on with its status and all its bytes, and its reservation is settled', async () => {
  const headers = { 'content-type': 'application/json' };
  const large = JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'x'.repeat(300_000) } });
  const long = setup();
  long.upstream.answer = () => new Response(large, { status: 400, headers });
  const res = await long.ai('/anthropic/v1/messages', post({ model: 'x' }));
  assert.equal(res.status, 400);
  assert.equal(await res.text(), large);
  await long.settle();
  assert.deepEqual(long.tokensUsed, [0]);

  // A body that stays open: its status goes on after a short time, then the bytes as they come.
  const slow = setup();
  let send!: ReadableStreamDefaultController<Uint8Array>;
  const bytes = (text: string) => new TextEncoder().encode(text);
  slow.upstream.answer = () =>
    new Response(new ReadableStream({ start: (c) => void (send = c).enqueue(bytes('{"a":')) }), { status: 401, headers });
  const open = await slow.ai('/anthropic/v1/messages', post({ model: 'x' }));
  assert.deepEqual([open.status, open.headers.get('x-should-retry')], [401, 'false']);
  await slow.settle();
  assert.deepEqual(slow.tokensUsed, [0]);
  send.enqueue(bytes('1}'));
  send.close();
  assert.equal(await open.text(), '{"a":1}');

  const broken = setup();
  broken.upstream.answer = () => new Response(new ReadableStream({ start: (c) => c.error(new Error('reset')) }), { status: 400, headers });
  const cut = await broken.ai('/anthropic/v1/messages', post({ model: 'x' }));
  assert.equal(cut.status, 400);
  await assert.rejects(cut.text(), /reset/);

  // The CLI goes away before the end, and the provider's side cannot be closed: no second error.
  const left = setup();
  const stays = { start: (c: ReadableStreamDefaultController) => c.enqueue(bytes('{')), cancel: () => Promise.reject(new Error('gone')) };
  left.upstream.answer = () => new Response(new ReadableStream(stays), { status: 400, headers });
  await (await left.ai('/anthropic/v1/messages', post({ model: 'x' }))).body!.cancel();
});

test('a Chat Completions stream is asked for its usage; a background response is refused', async () => {
  const { ai, upstream } = setup();
  await (await ai('/openai/v1/chat/completions', post({ model: 'x', stream: true, stream_options: { other: 1 } }))).text();
  assert.deepEqual(JSON.parse(upstream.got[0]!.body).stream_options, { other: 1, include_usage: true });
  await (await ai('/openai/v1/chat/completions', post({ model: 'x' }))).text();
  assert.equal(JSON.parse(upstream.got[1]!.body).stream_options, undefined, 'not a stream: unchanged');
  const res = await ai('/openai/v1/responses', post({ model: 'x', background: true }));
  assert.equal(res.status, 403);
  assert.equal(upstream.got.length, 2);
});

test('an answer with no final usage counts at least the estimate from the request and answer sizes', async () => {
  const { ai, upstream, tokensUsed, settle } = setup();
  upstream.answer = () => new Response('x'.repeat(4000), { headers: { 'content-type': 'text/plain' } });
  const request = post({ model: 'x', input: 'y'.repeat(3986) });
  const bytes = String(request.body).length;
  await (await ai('/openai/v1/responses', request)).text();
  await settle();
  // No usage read: the estimate (the unseen output is bounded by the call's few milliseconds, at 1,000 tokens a second).
  assert.deepEqual(tokensUsed, [Math.ceil((bytes + 4000) / 4)]);
});

test('a token count and the model list are not checked or counted', async () => {
  const { ai, modelChecks, tokensUsed, upstream, settle } = setup();
  upstream.answer = () => Response.json({ input_tokens: 42 });
  await (await ai('/anthropic/v1/messages/count_tokens', post({ model: 'x' }))).text();
  await (await ai('/google-ai-studio/v1beta/models/gemini-2.5-pro:countTokens', post({ contents: [] }))).text();
  await (await ai('/anthropic/v1/models', { method: 'GET' })).text();
  await settle();
  assert.deepEqual(modelChecks, []);
  assert.deepEqual(tokensUsed, []);
});

test("an answer's tokens are counted when its body ends: a JSON answer and an Anthropic stream", async () => {
  const { ai, upstream, tokensUsed, settle } = setup();
  upstream.answer = () =>
    Response.json({ id: 'msg_1', content: [], usage: { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 7 } });
  const json = await ai('/anthropic/v1/messages', post({ model: 'x' }));
  assert.equal(((await json.json()) as { id: string }).id, 'msg_1', 'the answer passes unchanged');
  const sse = [
    'event: message_start',
    `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 50, cache_creation_input_tokens: 5, output_tokens: 1 } } })}`,
    '',
    'event: message_delta',
    `data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 30 } })}`,
    '',
  ].join('\n');
  upstream.answer = () => new Response(sse, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  const stream = await ai('/anthropic/v1/messages', post({ model: 'x', stream: true }));
  assert.equal(await stream.text(), sse);
  await settle();
  // Cache reads count a tenth.
  assert.deepEqual(tokensUsed, [127, 85]);
});

test("the check reserves the call's most; the answer's tokens settle that reservation", async () => {
  const { ai, upstream, reserves, tokensUsed, settledWith, settle } = setup();
  upstream.answer = () => Response.json({ usage: { input_tokens: 10, output_tokens: 5 } });
  const request = post({ model: 'x', max_tokens: 1000 });
  await (await ai('/anthropic/v1/messages', request)).text();
  await settle();
  assert.deepEqual(reserves, [Math.ceil(String(request.body).length / 4) + 1000]);
  assert.deepEqual(tokensUsed, [15]);
  assert.deepEqual(settledWith, [{ tokens: reserves[0], at: 7 }]);
});

test('a stream cut after its input was read counts that input and the answer, not the whole request again', async () => {
  const { ai, upstream, tokensUsed, settle } = setup();
  const start = `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 40, cache_read_input_tokens: 9000, output_tokens: 1 } } })}\n\n`;
  upstream.answer = () => new Response(start, { headers: { 'content-type': 'text/event-stream' } });
  await (await ai('/anthropic/v1/messages', post({ model: 'x', max_tokens: 32_000, pad: 'p'.repeat(40_000) }))).text();
  await settle();
  const read = 40 + 900 + 1;
  assert.ok(tokensUsed[0]! >= read + Math.ceil(start.length / 4), 'at least the input read and the answer');
  assert.ok(tokensUsed[0]! < 10_000, 'neither the request bytes nor the whole 32,000 of output for a cut of a few ms');
});

test("a Gemini stream counts by Google's own numbers, whatever type its header names; an estimate leaves one line of numbers", async () => {
  const { ai, upstream, tokensUsed, logs, settle } = setup();
  const chunk = (usage: object, more: object) =>
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello' }], role: 'model' }, ...more }], usageMetadata: usage })}\r\n\r\n`;
  const prompt = { promptTokenCount: 50_000, candidatesTokenCount: 300 };
  const first = chunk({ ...prompt, totalTokenCount: 50_300 }, {});
  const last = chunk({ ...prompt, totalTokenCount: 50_300, cachedContentTokenCount: 48_000 }, { finishReason: 'STOP' });
  const path = '/google-ai-studio/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse';
  for (const type of ['text/event-stream', 'application/json']) {
    upstream.answer = () => new Response(first + last, { headers: { 'content-type': type } });
    await (await ai(path, post({ contents: [] }))).text();
  }
  await settle();
  assert.deepEqual(tokensUsed, [7_100, 7_100]);
  assert.deepEqual(logs, []);

  upstream.answer = () => new Response(first, { headers: { 'content-type': 'text/event-stream' } });
  await (await ai(path, post({ contents: [] }))).text();
  await settle();
  assert.ok(tokensUsed[2]! >= 50_300 + Math.ceil(first.length / 4));
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /^outbound \S+ ai: \d+ tokens by an estimate: 50300 read, \d+ most input, \d+ bytes, \d+ ms$/);
});

test('an OpenAI stream cut before its usage counts its input and the time that the model had to write', async () => {
  const { ai, upstream, tokensUsed, settle } = setup();
  const delta = 'data: {"type":"response.output_text.delta","delta":"a"}\n\n';
  upstream.answer = () => {
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        controller.enqueue(new TextEncoder().encode(delta));
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  const request = post({ model: 'x', stream: true });
  await (await ai('/openai/v1/responses', request)).text();
  await settle();
  // 1,000 tokens a second for 50 ms at least (a timer can come a little early).
  assert.ok(tokensUsed[0]! >= Math.ceil(String(request.body).length / 4) + 50, String(tokensUsed[0]));
});

test('a check that passes with no reservation still settles the answer', async () => {
  const { ai, upstream, tokensUsed, settledWith, settle } = setup({ modelAllowed: async () => ({ ok: true }) });
  upstream.answer = () => Response.json({ usage: { total_tokens: 12 } });
  await (await ai('/openai/v1/responses', post({ model: 'x' }))).text();
  await settle();
  assert.deepEqual(tokensUsed, [12]);
  assert.deepEqual(settledWith, [undefined]);
});

test("a provider's error answer gives the reservation back; a gateway or network failure keeps it", async () => {
  const { ai, upstream, tokensUsed, reserves, settle } = setup();
  upstream.answer = () => Response.json({ error: { type: 'overloaded' }, usage: { total_tokens: 9 } }, { status: 529 });
  await (await ai('/openai/v1/responses', post({ model: 'x' }))).text();
  await settle();
  assert.deepEqual(tokensUsed, [0]);
  for (const status of [502, 504, 524]) {
    upstream.answer = () => new Response('gateway', { status });
    await (await ai('/openai/v1/responses', post({ model: 'x' }))).text();
  }
  upstream.answer = () => {
    throw new Error('network');
  };
  assert.equal((await ai('/openai/v1/responses', post({ model: 'x' }))).status, 502);
  await settle();
  // Kept: settled at the reservation itself (the count stays, and the call is no longer open).
  assert.deepEqual(tokensUsed, [0, ...reserves.slice(1)]);
  assert.equal(tokensUsed.length, 5);
});

test('more than one answer per call is refused (OpenAI n, Gemini candidateCount in both spellings)', async () => {
  const { ai, upstream } = setup();
  const gemini = '/google-ai-studio/v1beta/models/gemini-2.5-pro:generateContent';
  assert.equal((await ai('/openai/v1/chat/completions', post({ model: 'x', n: 2 }))).status, 403);
  assert.equal((await ai(gemini, post({ generationConfig: { candidateCount: 3 } }))).status, 403);
  assert.equal((await ai(gemini, post({ generation_config: { candidate_count: 8 } }))).status, 403);
  assert.equal((await ai(gemini, post({ generationConfig: { candidate_count: 2 } }))).status, 403);
  assert.equal((await ai('/openai/v1/chat/completions', post({ model: 'x', n: 1 }))).status, 200);
  assert.equal((await ai(gemini, post({ generation_config: { candidate_count: 1 } }))).status, 200);
  assert.equal(upstream.got.length, 2);
});

test('the answer passes back with the allowed headers only', async () => {
  const { ai, upstream } = setup();
  upstream.answer = () =>
    new Response('{}', { headers: { 'content-type': 'application/json', 'set-cookie': 'a=b', 'cf-aig-log-id': 'x' } });
  const res = await ai('/anthropic/v1/messages', post({}));
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal(res.headers.get('cf-aig-log-id'), null);
});

test('a key that the provider refuses is not asked again; for other errors the provider says if the CLI tries again', async () => {
  const { ai, upstream } = setup();
  const message = { method: 'POST', body: JSON.stringify({ model: 'm', max_tokens: 1, messages: [] }) };
  const answers = [
    [401, {}, 'false'],
    [401, { 'x-should-retry': 'true' }, 'false'],
    [529, { 'x-should-retry': 'true' }, 'true'],
    [429, {}, null],
  ] as const;
  for (const [status, headers, told] of answers) {
    upstream.answer = () => Response.json({ type: 'error' }, { status, headers });
    const res = await ai('/anthropic/v1/messages', message);
    assert.equal(res.status, status);
    assert.equal(res.headers.get('x-should-retry'), told);
  }
});

test('a call that the organization refuses for one field of Claude Code goes once more without it', async () => {
  const refusal = (names: string) => {
    const message = `The requested features are not available for HIPAA-configured organizations: ${names}.`;
    return Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 });
  };
  const answer = { type: 'message', content: [{ type: 'text', text: 'Fine.' }], usage: { input_tokens: 40, output_tokens: 2 } };
  const edits = { edits: [{ type: 'clear_thinking_20251015', keep: 'all', note: 'é 🙂' }] };
  const sent = { model: 'm', context_management: edits, max_tokens: 9, messages: [{ role: 'user', content: 'Grüße, context_management' }] };
  const { context_management: _left, ...without } = sent;
  const beta = 'effort-2025-11-24,context-management-2025-06-27,interleaved-thinking-2025-05-14';
  const call = (body: object) => ({
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'anthropic-beta': beta },
  });

  const one = setup();
  one.upstream.answer = (_url, body) => ('context_management' in JSON.parse(body) ? refusal('context_management') : Response.json(answer));
  const res = await one.ai('/anthropic/v1/messages', call(sent));
  assert.deepEqual([res.status, await res.json()], [200, answer]);
  await one.settle();
  const [first, second] = one.upstream.got;
  assert.equal(one.upstream.got.length, 2);
  assert.deepEqual(JSON.parse(first!.body), sent);
  assert.deepEqual(JSON.parse(second!.body), without);
  assert.equal(first!.headers['anthropic-beta'], beta);
  assert.equal(second!.headers['anthropic-beta'], 'effort-2025-11-24,interleaved-thinking-2025-05-14');
  // One place is held for both, and only the answer counts: the refused call made no tokens.
  assert.equal(one.reserves.length, 1);
  assert.deepEqual(one.tokensUsed, [42]);
  const lines = one.logs.filter((line) => line.includes('context_management'));
  assert.deepEqual(lines, ['outbound ai: context_management was refused, sent again without it']);

  // Refused again, or for another feature, or a call without the field: the program gets the refusal as it is.
  for (const [names, body, calls] of [
    ['context_management', sent, 2],
    ['code_execution', sent, 1],
    ['context_management, code_execution', sent, 1],
    ['context_management', without, 1],
  ] as const) {
    const other = setup();
    other.upstream.answer = () => refusal(names);
    const refused = await other.ai('/anthropic/v1/messages', call(body));
    assert.equal(refused.status, 400);
    assert.ok((await refused.text()).includes(`organizations: ${names}.`));
    await other.settle();
    assert.equal(other.upstream.got.length, calls, names);
    assert.deepEqual(other.tokensUsed, [0]);
  }
  // A run that ended meanwhile sends nothing more, and neither does one of which nobody can say it. What is held goes back. A field that no Claude Code sends, of many kilobytes, is not taken out.
  const long = { ...sent, context_management: { note: 'x'.repeat(20_000) } };
  for (const [state, body] of [
    [setup({ ended: true }), sent],
    [setup({ ended: 'unread' }), sent],
    [setup(), long],
  ] as const) {
    state.upstream.answer = () => refusal('context_management');
    assert.equal((await state.ai('/anthropic/v1/messages', call(body))).status, 400);
    await state.settle();
    assert.equal(state.upstream.got.length, 1);
    assert.deepEqual(state.tokensUsed, [0]);
  }
  // The second call can fail as any call: a gateway failure keeps what is held, once. With no other beta the header goes.
  const down = setup();
  down.upstream.answer = (_url, body) =>
    'context_management' in JSON.parse(body) ? refusal('context_management') : new Response('gateway', { status: 502 });
  const only = { ...call(sent), headers: { 'content-type': 'application/json', 'anthropic-beta': 'context-management-2025-06-27' } };
  assert.equal((await down.ai('/anthropic/v1/messages', only)).status, 502);
  await down.settle();
  assert.deepEqual(down.tokensUsed, down.reserves);
  assert.equal(down.reserves.length, 1);
  assert.equal('anthropic-beta' in down.upstream.got[1]!.headers, false);

  const wrong = setup();
  wrong.upstream.answer = () => Response.json({ type: 'error', error: { message: 'messages: bad' } }, { status: 400 });
  assert.equal((await wrong.ai('/anthropic/v1/messages', call(sent))).status, 400);
  assert.equal(wrong.upstream.got.length, 1);
});

test('a Zernio read passes, with the workspace token added', async () => {
  const { mcp, upstream } = setup();
  const res = await mcp(toolCall(READ, {}), {
    headers: { 'content-type': 'application/json', authorization: 'Bearer from-sandbox', 'mcp-session-id': 's1' },
  });
  assert.equal(res.status, 200);
  const got = upstream.got[0]!;
  assert.equal(got.url, 'https://mcp.zernio.com/v2/mcp');
  assert.equal(got.headers.authorization, 'Bearer zr-token');
  assert.equal(got.headers['mcp-session-id'], 's1');
});

test('an ad write that is not staged is refused, and a staged one passes (the self-hosted Zernio rule)', async () => {
  const { mcp, upstream } = setup();
  const refused = (await (await mcp(toolCall(STAGEABLE, { campaign_id: '1', status: 'PAUSED' }))).json()) as {
    result: { isError: boolean; content: { text: string }[] };
  };
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0]!.text, /staged/);
  assert.equal(upstream.got.length, 0);
  await mcp(toolCall(STAGEABLE, { campaign_id: '1', status: 'PAUSED', stage: true }));
  assert.equal(upstream.got.length, 1);
  // Through the v1 gateway, the same rule.
  await mcp(toolCall('call_tool', { name: STAGEABLE, arguments: { campaign_id: '1', status: 'PAUSED' } }));
  assert.equal(upstream.got.length, 1);
  // A name a loose lookup could take for the gateway.
  await mcp(toolCall('Call_Tool', { name: READ, arguments: {} }));
  assert.equal(upstream.got.length, 1);
});

/** The id of the request Zernio got: its answer uses it, as a real server does. */
const sentIds = (body: string): unknown[] => {
  return [(JSON.parse(body) as { id?: unknown }).id];
};
const toolReply = (id: unknown, text: string, isError = false) => ({
  jsonrpc: '2.0',
  id,
  result: { isError, content: [{ type: 'text', text }] },
});
const stagingCall = (id: unknown) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: STAGEABLE, arguments: { campaign_id: '1', status: 'PAUSED', stage: true } },
});
const asEvents = (replies: unknown[]) =>
  new Response(replies.map((r) => `event: message\ndata: ${JSON.stringify(r)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

test("a chat's staged write: the change that Zernio's answer names is kept for the run's chat, and the sandbox gets its own id back", async () => {
  const { mcp, upstream, staged, settle } = setup();
  const change = 'a1b2c3d4e5f6a1b2c3d4e5f6';
  // As the MCP server answers: Zernio's JSON in a tool result's text, in an event stream.
  upstream.answer = (_url, body) =>
    asEvents([toolReply(sentIds(body)[0], JSON.stringify({ id: change, object: 'ad_change', status: 'staged' }))]);
  const res = await mcp(JSON.stringify(stagingCall(7)));
  // The hook sent the call under its own id; the sandbox reads the whole answer, under the id it gave.
  assert.match(String(sentIds(upstream.got[0]!.body)[0]), /^madison-stage-[0-9a-f-]{36}$/);
  const text = await res.text();
  assert.match(text, new RegExp(change));
  assert.equal(JSON.parse(text.split('data: ')[1]!.trim()).id, 7);
  assert.doesNotMatch(text, /madison-stage-/);
  await settle();
  assert.deepEqual(staged, [`run:${change}`]);
  // A read naming a change id is not a staging: nothing kept.
  upstream.answer = (_url, body) => Response.json(toolReply(sentIds(body)[0], `{"change":{"id":"${'b'.repeat(24)}"}}`));
  await (await mcp(toolCall(READ, {}))).text();
  // A failed answer keeps nothing either.
  upstream.answer = (_url, body) =>
    new Response(JSON.stringify(toolReply(sentIds(body)[0], `{"change":{"id":"${'c'.repeat(24)}"}}`)), { status: 500 });
  await (await mcp(JSON.stringify(stagingCall(8)))).text();
  await settle();
  assert.deepEqual(staged, [`run:${change}`]);
});

test('only the answer to the staging call is read: not another call of the session, not an error, not a planted id', async () => {
  const { mcp, upstream, staged, settle } = setup();
  const own = 'a1b2c3d4e5f6a1b2c3d4e5f6';
  const other = 'f'.repeat(24);
  // Two answers in one stream: the one of the staging write, and one of another chat's change under the id that the sandbox gave.
  upstream.answer = (_url, body) =>
    asEvents([
      toolReply(sentIds(body)[0], JSON.stringify({ id: own, object: 'ad_change' })),
      toolReply(1, JSON.stringify({ id: other, object: 'ad_change' })),
    ]);
  const answers = await (await mcp(JSON.stringify(stagingCall(1)))).text();
  assert.equal(answers.match(/"id":1,/g)?.length, 2, 'both answers carry the id the sandbox gave');
  await settle();
  assert.deepEqual(staged, [`run:${own}`]);
  // Another request of the session answering under the sandbox's own id: not the staging call's answer.
  upstream.answer = () => Response.json(toolReply(2, JSON.stringify({ id: other, object: 'ad_change' })));
  await (await mcp(JSON.stringify(stagingCall(2)))).text();
  // A staging call that failed: its words may name any change.
  upstream.answer = (_url, body) => Response.json(toolReply(sentIds(body)[0], `{"change":{"id":"${other}"}}`, true));
  await (await mcp(JSON.stringify(stagingCall(3)))).text();
  // A value the sandbox sent, echoed in the staged change, shaped as another change's id: the change's own id counts.
  upstream.answer = (_url, body) =>
    Response.json(
      toolReply(sentIds(body)[0], JSON.stringify({ name: `"change":{"id":"${other}"`, id: '3'.repeat(24), object: 'ad_change' })),
    );
  await (await mcp(JSON.stringify(stagingCall(4)))).text();
  await settle();
  assert.deepEqual(staged, [`run:${own}`, `run:${'3'.repeat(24)}`]);
  // The shapes of v2 (in a result) and of v1.
  for (const answer of [{ result: { id: '1'.repeat(24), object: 'ad_change' } }, { change: { id: '2'.repeat(24), status: 'staged' } }]) {
    upstream.answer = (_url, body) => Response.json(toolReply(sentIds(body)[0], JSON.stringify(answer)));
    await (await mcp(JSON.stringify(stagingCall('x')))).text();
  }
  await settle();
  assert.deepEqual(staged, [`run:${own}`, `run:${'3'.repeat(24)}`, `run:${'1'.repeat(24)}`, `run:${'2'.repeat(24)}`]);
});

test("the hook's ids come back whole when the answer's chunks cut them, and so does every character", async () => {
  const { mcp, upstream } = setup();
  const copy = "Ad copy 🚀 ünïcode — 漢字 $& $' done";
  upstream.answer = (_url, body) => {
    const text = JSON.stringify(toolReply(sentIds(body)[0], copy));
    const bytes = new TextEncoder().encode(text);
    // One byte a chunk: every id is cut.
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  };
  assert.deepEqual(await (await mcp(JSON.stringify(stagingCall('mine')))).json(), toolReply('mine', copy));
  // An id the sandbox chose with replacement patterns in it comes back as it was.
  assert.deepEqual(await (await mcp(JSON.stringify(stagingCall("a$'b$&")))).json(), toolReply("a$'b$&", copy));
});

test('an event of a staging answer reaches the sandbox at once, before the stream ends', async () => {
  const { mcp, upstream } = setup();
  let end!: () => void;
  upstream.answer = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(': ping\n\nevent: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n'),
          );
          end = () => controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  const reader = (await mcp(JSON.stringify(stagingCall(1)))).body!.getReader();
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /notifications\/progress"}\n\n$/);
  end();
});

test("a job's answer is never read for staged changes", async () => {
  const { mcp, upstream, staged, settle } = setup({ scope: { kind: 'job', jobId: 'j1', turnId: 't1' } });
  upstream.answer = () => Response.json({ change: { id: 'd'.repeat(24) } });
  await (await mcp(toolCall(READ, {}))).text();
  await settle();
  assert.deepEqual(staged, []);
});

test('a job may only read, even a staged write', async () => {
  const { mcp, upstream } = setup({ scope: { kind: 'job', jobId: 'j1', turnId: 't1' } });
  await mcp(toolCall(STAGEABLE, { campaign_id: '1', status: 'PAUSED', stage: true }));
  await mcp(toolCall(ASK, { name: 'x' }));
  await mcp(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'x' } }));
  assert.equal(upstream.got.length, 0);
  await mcp(toolCall(READ, {}));
  assert.equal(upstream.got.length, 1);
});

test('a write outside ads opens a card in the Durable Object and does not run; an Allow lets it pass', async () => {
  const waiting = setup();
  const res = (await (await waiting.mcp(toolCall(ASK, { name: 'Team A' }))).json()) as {
    result: { isError: boolean; content: { text: string }[] };
  };
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0]!.text, /waits for staff/);
  assert.deepEqual(waiting.holds, [{ toolName: `mcp__zernio__${ASK}`, input: { name: 'Team A' }, message: waiting.holds[0]!.message }]);
  assert.equal(waiting.upstream.got.length, 0);

  const allowed = setup({ approved: true });
  await allowed.mcp(toolCall(ASK, { name: 'Team A' }));
  assert.equal(allowed.holds.length, 0);
  assert.equal(allowed.upstream.got.length, 1);
});

test('a write to an automation is refused, with no card, also after an Allow', async () => {
  const calls = [
    ...['updateAutomation', 'restoreAutomationVersion', 'startAutomationRun', 'startAutomationManualRun', 'updateAutomationSettings'].map(
      (id) => toolCall('call_operation', { operation_id: id, arguments: { automationId: 'a'.repeat(24) } }),
    ),
    ...['activate_workflow', 'update_workflow', 'restore_workflow_version', 'trigger_workflow', 'trigger_api_call_workflow'].map((rest) =>
      toolCall('call_tool', { name: `workflows_${rest}`, arguments: { workflow_id: 'a'.repeat(24) } }),
    ),
  ];
  for (const approved of [false, true]) {
    const { mcp, upstream, holds } = setup({ approved });
    for (const call of calls) {
      const res = (await (await mcp(call)).json()) as { result: { isError: boolean; content: { text: string }[] } };
      assert.equal(res.result.isError, true, call);
      assert.match(res.result.content[0]!.text, /by hand in Zernio/, call);
    }
    assert.equal(holds.length, 0);
    assert.equal(upstream.got.length, 0);
  }
});

test('one request holds one message: a list of them is refused, also with one read in it', async () => {
  const { mcp, holds, upstream } = setup();
  for (const body of [`[${toolCall(READ, {}, 1)},${toolCall(ASK, { name: 'x' }, 2)}]`, `[${toolCall(READ, {}, 1)}]`]) {
    const res = await mcp(body);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /one JSON-RPC message per request/);
  }
  assert.equal(holds.length, 0);
  assert.equal(upstream.got.length, 0);
});

test('a body is rebuilt before it goes on: initialize loses elicitation and sampling', async () => {
  const { mcp, upstream } = setup();
  await mcp(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: { elicitation: {}, sampling: {}, roots: {} },
        clientInfo: { name: 'x', version: '1' },
      },
      extra: 'dropped',
    }),
  );
  const sent = JSON.parse(upstream.got[0]!.body) as { params: { capabilities: Record<string, unknown> }; extra?: unknown };
  assert.deepEqual(sent.params.capabilities, { roots: {} });
  assert.equal(sent.extra, undefined);
});

test('MCP: only /mcp, and no workspace token means Zernio is refused', async () => {
  const { call, upstream } = setup();
  assert.equal((await call('zernio', `http://zernio.madison.internal/t/${TOKEN}/other`, post({}))).status, 403);
  const none = setup({ zernioToken: null });
  assert.equal((await none.mcp(toolCall(READ, {}))).status, 403);
  assert.equal(none.upstream.got.length, 0);
  assert.equal(upstream.got.length, 0);
});

test('the hook logs no key, token or argument', async () => {
  const { mcp, ai, logs } = setup({ modelKey: 'ws-own-key' });
  await mcp(toolCall(STAGEABLE, { campaign_id: 'secret-campaign-name', status: 'PAUSED' }));
  await ai('/anthropic/v1/files', post({ prompt: 'private words' }));
  const all = logs.join('\n');
  assert.ok(logs.length >= 2);
  for (const word of ['ws-own-key', 'zr-token', 'gw-token', 'secret-campaign-name', 'private words', TOKEN])
    assert.ok(!all.includes(word), word);
});
