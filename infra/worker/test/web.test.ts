// Web access of a cloud chat, through the object and the hook as the platform wires them: web_fetch on
// Madison's tools host (the Worker fetches, never the sandbox; the address rules, the DNS check, the daily cap and the
// log line), and Anthropic's web search held to the run's budget. A job has neither.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_TOOLS, sitesLine, UNATTENDED_MARK } from '@madison/chat-tools';
import type { Limiter, WebVerdict } from '../src/ports.ts';
import { LINES_PER_MINUTE } from '../src/log-share.ts';
import { modelBodyProblem } from '../src/model-body.ts';
import { dohResolve } from '../src/web-fetch.ts';
import { meterSearches, WEB_SEARCH_TYPE, webSearchToolProblem } from '../src/web-search.ts';
import { claudeLines, harness, type Program, runAddresses, toolCall, WS } from './fakes.ts';

type ToolAnswer = { result?: { isError?: boolean; content?: { text: string }[]; tools?: { name: string }[] }; error?: { code: number } };

/** A chat CLI that sends Madison's tools host the given messages, and says what each answer was. */
const callsMadison =
  (messages: string[]): Program =>
  async ({ exec, out, request }) => {
    out(claudeLines('sess-1', '')[0]!);
    const { madison } = runAddresses(exec);
    const said: ToolAnswer[] = [];
    for (const body of messages) {
      const res = await request(madison ?? 'http://tools.madison.internal/none', {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
      });
      said.push(res.status === 200 ? ((await res.json()) as ToolAnswer) : { error: { code: res.status } });
    }
    for (const line of claudeLines('sess-1', JSON.stringify(said), { said: JSON.stringify(said) }).slice(1)) out(line);
    return 0;
  };

/** The limiter of a test: every turn allowed, `fetches` fetches a day, `searches` searches a run. */
function limiter(opts: { fetches?: number; searches?: number; down?: boolean; tokens?: boolean[] } = {}): Limiter & { fetched: number } {
  const l = {
    fetched: 0,
    allow: async () => ({ ok: true as const }),
    // The model check of each call, in order (none given: every call may go).
    canCallModel: async () =>
      (opts.tokens?.shift() ?? true)
        ? { ok: true as const }
        : { ok: false as const, message: 'Limit reached (1,000 model tokens per day).' },
    webFetch: async (): Promise<WebVerdict> => {
      if (opts.down) return { ok: false, message: 'Madison could not check this workspace.', unchecked: true };
      if (l.fetched >= (opts.fetches ?? 200))
        return { ok: false, message: 'Limit reached (2 web fetches per day), try again tomorrow at 00:00.' };
      l.fetched++;
      return { ok: true };
    },
    webSearchCap: async () => opts.searches ?? 5,
  };
  return l;
}

const said = (h: ReturnType<typeof harness>): ToolAnswer[] =>
  JSON.parse(
    h.socket
      .texts()
      .at(-1)!
      .replace(/^assistant: /, ''),
  ) as ToolAnswer[];
const text = (a: ToolAnswer): string => a.result?.content?.[0]?.text ?? '';

const PAGE = '<html><head><title>Acme</title></head><body><p>We sell shoes.</p><a href="/about">About</a></body></html>';

test('a chat lists web_fetch and reads a public page: the Worker fetches it, counts it, and logs no query or text', async () => {
  const l = limiter();
  const h = harness({ limiter: l });
  h.upstream.answer = (url) =>
    url.startsWith('https://acme.example/')
      ? new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : new Response('?', { status: 500 });
  h.container.programs = [
    callsMadison([
      JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      toolCall('web_fetch', { url: 'https://acme.example/shop?token=SECRET9' }, 2),
    ]),
  ];
  assert.equal(await h.send('chat-1', 'Read the site'), null);
  await h.settle();
  const [init, list, call] = said(h);
  assert.equal((init!.result as unknown as { protocolVersion: string }).protocolVersion, '2025-06-18');
  assert.deepEqual(
    list!.result!.tools!.map((t) => t.name),
    [...CHAT_TOOLS],
  );
  assert.equal(call!.result!.isError, undefined);
  assert.match(text(call!), /Title: Acme/);
  assert.match(text(call!), /We sell shoes\./);
  assert.match(text(call!), /https:\/\/acme\.example\/about/);
  assert.equal(l.fetched, 1);
  const got = h.upstream.got.find((g) => g.url.startsWith('https://acme.example/'))!;
  assert.equal(got.headers['user-agent'], 'Madison-web-fetch/1 (+https://github.com/zernio-dev/madison)');
  assert.equal(got.headers.cookie, undefined);
  assert.equal(got.headers.authorization, undefined);
  const lines = h.logs.filter((l) => l.startsWith('web_fetch'));
  assert.deepEqual(lines, [`web_fetch ${WS}: acme.example/shop 200 ${PAGE.length}B`]);
  for (const line of h.logs) assert.doesNotMatch(line, /SECRET9|We sell shoes/);
});

test('refused calls share the log lines of a minute, and a page that was opened has its line after them too', async () => {
  const h = harness({ limiter: limiter() });
  h.upstream.answer = () => new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const refused = Array.from({ length: LINES_PER_MINUTE + 5 }, (_, i) => toolCall('web_fetch', { url: 'http://127.0.0.1/' }, i + 1));
  h.container.programs = [callsMadison([...refused, toolCall('web_fetch', { url: 'https://acme.example/shop' }, 99)])];
  assert.equal(await h.send('chat-1', 'Read the site'), null);
  await h.settle();
  const lines = h.logs.filter((l) => l.startsWith('web_fetch'));
  assert.equal(lines.filter((l) => l.includes(' refused ')).length, LINES_PER_MINUTE);
  assert.equal(lines.at(-1), `web_fetch ${WS}: acme.example/shop 200 ${PAGE.length}B`);
});

test('web_fetch refuses inner addresses before any request, also by DNS and on a redirect, and refused ones are not counted', async () => {
  const l = limiter();
  const h = harness({ limiter: l, addresses: { 'inward.example': ['10.0.0.7'], 'six.example': ['2606:4700::1', 'fd00::5'] } });
  h.upstream.answer = (url) =>
    url.startsWith('https://jump.example/')
      ? new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
      : new Response('ok', { headers: { 'content-type': 'text/plain' } });
  const urls = [
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://localhost/',
    'https://example.com:8443/',
    'file:///etc/passwd',
    'https://inward.example/',
    'https://six.example/',
    'https://jump.example/',
  ];
  h.container.programs = [callsMadison(urls.map((url, i) => toolCall('web_fetch', { url }, i + 1)))];
  await h.send('chat-1', 'go');
  await h.settle();
  const answers = said(h);
  assert.ok(
    answers.every((a) => a.result?.isError === true),
    JSON.stringify(answers),
  );
  assert.match(text(answers[0]!), /private network/);
  assert.match(text(answers[2]!), /no public site/);
  assert.match(text(answers[3]!), /standard ports/);
  assert.match(text(answers[4]!), /Only http and https/);
  assert.match(text(answers[5]!), /points to this computer or a private network/);
  assert.match(text(answers[6]!), /points to this computer or a private network/);
  assert.match(text(answers[7]!), /redirects to an address that is not fetched.*private network/);
  // No request left for an inner host: only the jump page, which redirected.
  assert.deepEqual(
    h.upstream.got.filter((g) => !g.url.includes('gateway.ai')).map((g) => g.url),
    ['https://jump.example/'],
  );
  // The five refused by their address are not counted; the three that needed DNS or a request are.
  assert.equal(l.fetched, 3);
});

test('the day cap and a limiter that cannot be read refuse web_fetch, with the limiter’s message', async () => {
  const l = limiter({ fetches: 1 });
  const h = harness({ limiter: l });
  h.upstream.answer = () => new Response('page', { headers: { 'content-type': 'text/plain' } });
  h.container.programs = [
    callsMadison([toolCall('web_fetch', { url: 'https://a.example/' }, 1), toolCall('web_fetch', { url: 'https://a.example/2' }, 2)]),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const [first, second] = said(h);
  assert.equal(first!.result!.isError, undefined);
  assert.equal(second!.result!.isError, true);
  assert.match(text(second!), /Limit reached \(2 web fetches per day\)/);
  assert.ok(h.logs.includes('web_fetch ws-test-1: a.example/2 capped 0B'));

  const down = harness({ limiter: limiter({ down: true }) });
  down.container.programs = [callsMadison([toolCall('web_fetch', { url: 'https://a.example/' })])];
  await down.send('chat-1', 'go');
  await down.settle();
  assert.match(text(said(down)[0]!), /could not check this workspace/);
  assert.equal(down.upstream.got.length, 0);

  // A limiter with no web_fetch check: refused, never fetched.
  const none = harness({ limiter: { allow: async () => ({ ok: true }) } });
  none.container.programs = [callsMadison([toolCall('web_fetch', { url: 'https://a.example/' })])];
  await none.send('chat-1', 'go');
  await none.settle();
  assert.equal(said(none)[0]!.result!.isError, true);
  assert.equal(none.upstream.got.length, 0);
});

test('the tools host serves only its MCP methods, one message at a time', async () => {
  const h = harness({ limiter: limiter() });
  h.container.programs = [
    callsMadison([
      JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list' }),
      toolCall('no_such_tool', {}, 3),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
      'not json',
    ]),
  ];
  await h.send('chat-1', 'go');
  await h.settle();
  const [batch, other, tool, ping, bad] = said(h);
  assert.deepEqual(batch!.error, { code: 400 });
  assert.equal(other!.error!.code, -32601);
  assert.equal(tool!.error!.code, -32602);
  assert.deepEqual(ping!.result, {});
  assert.deepEqual(bad!.error, { code: 400 });
});

test('a job has no tools host and no web search', async () => {
  const h = harness({ limiter: limiter() });
  let madison: string | null = 'unset';
  let toolsStatus = 0;
  let searchStatus = 0;
  h.container.programs = [
    async ({ exec, out, request }) => {
      madison = runAddresses(exec).madison;
      toolsStatus = (
        await request('http://tools.madison.internal/t/x/mcp', {
          method: 'POST',
          body: toolCall('web_fetch', { url: 'https://a.example/' }),
        })
      ).status;
      const { ai } = runAddresses(exec);
      searchStatus = (
        await request(`${ai}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'm', messages: [], tools: [{ type: WEB_SEARCH_TYPE, name: 'web_search' }] }),
        })
      ).status;
      for (const line of claudeLines('sess-j', '', { said: 'done' })) out(line);
      return 0;
    },
  ];
  const result = await h.workspace.runJob('job-1', 'Check', {
    type: 'object',
    properties: { said: { type: 'string' } },
    required: ['said'],
    additionalProperties: false,
  });
  assert.equal(result.status, 'done');
  assert.equal(madison, null);
  assert.equal(toolsStatus, 421);
  assert.equal(searchStatus, 403);
  assert.ok(!h.container.interceptsAtCli[0]!.includes('http tools.madison.internal'));
});

/** A chat CLI that sends the given model requests (Anthropic) and keeps what reached the gateway. */
const searches =
  (bodies: Record<string, unknown>[], statuses: number[]): Program =>
  async ({ exec, out, request }) => {
    out(claudeLines('sess-1', '')[0]!);
    const { ai } = runAddresses(exec);
    for (const body of bodies) {
      const res = await request(`${ai}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      statuses.push(res.status);
      await res.text();
    }
    for (const line of claudeLines('sess-1', 'done').slice(1)) out(line);
    return 0;
  };

test('web search: max_uses set to a share of the run’s budget, unused searches given back, refused when none are left', async () => {
  const h = harness({ limiter: limiter({ searches: 5 }) });
  const used = [1, 2, 2];
  let call = 0;
  h.upstream.answer = () =>
    new Response(
      `event: message_start\ndata: {"usage":{"server_tool_use":{"web_search_requests":0}}}\n\nevent: message_delta\ndata: {"usage":{"server_tool_use":{"web_search_requests":${used[call++] ?? 0}}}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  const tool = { type: WEB_SEARCH_TYPE, name: 'web_search', max_uses: 8 };
  const statuses: number[] = [];
  h.container.programs = [
    searches(
      [
        { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'q1' }], tools: [tool] },
        { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'q2' }], tools: [tool] },
        { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'q3' }], tools: [tool] },
        { model: 'm', max_tokens: 10, messages: [{ role: 'user', content: 'q4' }], tools: [tool] },
      ],
      statuses,
    ),
  ];
  await h.send('chat-1', 'search');
  await h.settle();
  const sent = h.upstream.got
    .filter((g) => g.url.includes('/anthropic/v1/messages'))
    .map((g) => JSON.parse(g.body) as { tools: { max_uses: number }[] });
  // At most 2 per request, so that parallel searches share the 5: 2 held, 1 used (4 left); 2 held and used (2 left);
  // 2 held and used (none left), and the fourth request never leaves.
  assert.deepEqual(statuses, [200, 200, 200, 403], h.logs.join('\n'));
  assert.deepEqual(
    sent.map((b) => b.tools[0]!.max_uses),
    [2, 2, 2],
  );
});

test('web search: a request that the model token check refuses gives back what it held, and never leaves', async () => {
  const h = harness({ limiter: limiter({ searches: 3, tokens: [false, true, true] }) });
  h.upstream.answer = () =>
    new Response(
      'event: message_delta\ndata: {"usage":{"server_tool_use":{"web_search_requests":2}}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  const tool = { type: WEB_SEARCH_TYPE, name: 'web_search', max_uses: 8 };
  const statuses: number[] = [];
  const ask = (q: string) => ({ model: 'm', max_tokens: 10, messages: [{ role: 'user', content: q }], tools: [tool] });
  h.container.programs = [searches([ask('q1'), ask('q2'), ask('q3')], statuses)];
  await h.send('chat-1', 'search');
  await h.settle();
  const sent = h.upstream.got
    .filter((g) => g.url.includes('/anthropic/v1/messages'))
    .map((g) => (JSON.parse(g.body) as { tools: { max_uses: number }[] }).tools[0]!.max_uses);
  // Refused by the token cap: its 2 go back (3 left); then 2 held and used (1 left); then the last 1.
  assert.deepEqual(statuses, [403, 200, 200], h.logs.join('\n'));
  assert.deepEqual(sent, [2, 1]);
});

test('web search: a declaration with other fields, another version, or in a job or a token count is handled by its rule', () => {
  assert.equal(webSearchToolProblem({ type: WEB_SEARCH_TYPE, name: 'web_search', max_uses: 3, allowed_domains: ['a.com'] }), null);
  assert.match(webSearchToolProblem({ type: WEB_SEARCH_TYPE, name: 'web_search', extra: 1 })!, /field extra/);
  assert.match(webSearchToolProblem({ type: WEB_SEARCH_TYPE, name: 'other' })!, /named web_search/);
  assert.match(webSearchToolProblem({ type: WEB_SEARCH_TYPE, name: 'web_search', max_uses: 0 })!, /max_uses/);
  assert.equal(modelBodyProblem('anthropic', { tools: [{ type: WEB_SEARCH_TYPE, name: 'web_search' }] }), null);
  assert.match(modelBodyProblem('anthropic', { tools: [{ type: 'web_search_20260209', name: 'web_search' }] })!, /runs at the provider/);
  assert.match(modelBodyProblem('anthropic', { tools: [{ type: 'web_fetch_20250910', name: 'web_fetch' }] })!, /runs at the provider/);
  assert.match(modelBodyProblem('openai', { tools: [{ type: 'web_search' }] })!, /runs at the provider/);
  assert.match(modelBodyProblem('google-ai-studio', { tools: [{ googleSearch: {} }] })!, /runs at the provider/);
  // Stored objects by id stay refused.
  assert.match(modelBodyProblem('anthropic', { container: 'c1', tools: [{ type: WEB_SEARCH_TYPE, name: 'web_search' }] })!, /container/);
  assert.match(modelBodyProblem('openai', { previous_response_id: 'r1' })!, /previous_response_id/);
  // Earlier search results in the history pass: they are the model's data.
  assert.equal(
    modelBodyProblem('anthropic', {
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'acme' } },
            {
              type: 'web_search_tool_result',
              tool_use_id: 's1',
              content: [{ type: 'web_search_result', url: 'https://a.com', title: 'A', encrypted_content: 'x' }],
            },
          ],
        },
      ],
    }),
    null,
  );
});

test('meterSearches passes the body on and reads the largest count, also when cut between chunks; a cancel reads nothing', async () => {
  const chunks = ['data: {"usage":{"server_tool_use":{"web_search_', 'requests":1}}}\n', 'data: {"web_search_requests": 4}\n'];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
      c.close();
    },
  });
  let got: number | null | undefined;
  const res = meterSearches(new Response(body), (n) => (got = n));
  assert.equal(await res.text(), chunks.join(''));
  assert.equal(got, 4);

  let cancelled: number | null | undefined;
  const slow = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
  const metered = meterSearches(new Response(slow), (n) => (cancelled = n));
  await metered.body!.cancel();
  assert.equal(cancelled, null);
});

test('dohResolve reads the A and AAAA answers only (a CNAME is followed by the resolver), none for a name that does not exist, and fails on an error', async () => {
  const asked: string[] = [];
  const answers: Record<string, unknown> = {
    A: {
      Status: 0,
      Answer: [
        { type: 5, data: 'alias.example.com.' },
        { type: 1, data: '10.0.0.7' },
      ],
    },
    AAAA: { Status: 0, Answer: [{ type: 28, data: '2606:4700::1' }] },
  };
  const fake = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(`${url.host} ${url.searchParams.get('name')} ${url.searchParams.get('type')}`);
    return Response.json(answers[url.searchParams.get('type')!]);
  }) as typeof fetch;
  assert.deepEqual(await dohResolve(fake)('shop.example.com', AbortSignal.timeout(1000)), ['10.0.0.7', '2606:4700::1']);
  assert.deepEqual(asked.sort(), ['cloudflare-dns.com shop.example.com A', 'cloudflare-dns.com shop.example.com AAAA']);
  answers.A = { Status: 3 };
  answers.AAAA = { Status: 3 };
  assert.deepEqual(await dohResolve(fake)('none.example.com', AbortSignal.timeout(1000)), []);
  const down = (async () => new Response('', { status: 502 })) as typeof fetch;
  await assert.rejects(dohResolve(down)('shop.example.com', AbortSignal.timeout(1000)), /could not be looked up/);
});

test('meterSearches: a stream that ends with no message_stop (an error event, a cut) gives nothing back; a JSON body is whole', async () => {
  const read = async (text: string, type: string) => {
    let got: number | null | undefined;
    await meterSearches(new Response(text, { headers: { 'content-type': type } }), (n) => (got = n)).text();
    return got;
  };
  const start = 'event: message_start\ndata: {"type":"message_start","usage":{"server_tool_use":{"web_search_requests":0}}}\n\n';
  assert.equal(await read(`${start}event: error\ndata: {"type":"error"}\n\n`, 'text/event-stream'), null);
  assert.equal(await read(`${start}event: message_stop\ndata: {"type":"message_stop"}\n\n`, 'text/event-stream'), 0);
  assert.equal(await read('{"usage":{"server_tool_use":{"web_search_requests":2}}}', 'application/json'), 2);
});

test('a scheduled run opens only the sites of its routine, also on a redirect, and its chat says which one was left out', async () => {
  const l = limiter();
  const h = harness({ limiter: l });
  h.upstream.answer = (url) =>
    url === 'https://acme.example/'
      ? new Response(null, { status: 301, headers: { location: 'https://www.acme.example/home' } })
      : url === 'https://acme.example/away'
        ? new Response(null, { status: 302, headers: { location: 'https://moved.example/?q=1' } })
        : new Response('Shoes', { headers: { 'content-type': 'text/plain' } });
  const urls = [
    'https://acme.example/',
    'https://acme.example/away',
    'https://acme.example/away',
    'https://other.example/?q=spend-120',
    'https://other.example/again',
    'https://own.example/pricing',
  ];
  const calls = callsMadison(urls.map((url, i) => toolCall('web_fetch', { url }, i + 1)));
  h.container.programs = [calls, calls];
  const line = sitesLine({ prompt: 'Compare our prices with acme.example', website: 'https://own.example' });
  await h.send('chat-1', `Compare our prices with acme.example\n\n${UNATTENDED_MARK} do not ask questions.\n${line}`);
  await h.settle();
  const answers = said(h);
  assert.deepEqual(
    answers.map((a) => a.result?.isError === true),
    [false, true, true, true, true, false],
  );
  assert.match(
    text(answers[1]!),
    /page of acme\.example was left out: it leads to another site.*add that whole address .* to the text of the routine/,
  );
  assert.match(text(answers[3]!), /page of other\.example was left out\./);
  assert.equal(
    h.upstream.got.some((g) => /other\.example|moved\.example/.test(g.url)),
    false,
    'no request goes to a site that the routine does not name',
  );
  assert.equal(l.fetched, 4, 'a page that is left out is not counted');
  assert.deepEqual(
    h.socket.texts().flatMap((line) => /^notice: A page of (\S+ was left out[.:](?: it leads to another site\.)?)/.exec(line)?.[1] ?? []),
    ['acme.example was left out: it leads to another site.', 'other.example was left out.'],
    'each site once',
  );
  assert.equal(
    [...answers.map((a) => text(a)), ...h.socket.texts()].some((said) => said.includes('moved')),
    false,
    'the address that the other server chose is in no text',
  );
  // The next message is a person's: the chat opens any page again.
  await h.send('chat-1', 'Read them again');
  await h.settle();
  assert.deepEqual(
    said(h).map((a) => a.result?.isError === true),
    [false, false, false, false, false, false],
  );
});

test('a scheduled run stages an ad change only with addresses of the sites of its routine', async () => {
  const h = harness();
  const ad = (imageUrl: string, id: number) =>
    toolCall('call_operation', { operation_id: 'createAdAccountAd', arguments: { stage: 'true', body: { imageUrl } } }, id);
  // A path or a number is refused with the form that goes through: the first address.
  const pictures = ['https://acme.example/a.png', 'https://other.example/a.png?d=spend-120', '/a.png', '3405803783'];
  const got: string[] = [];
  h.container.programs = [
    async ({ exec, out, request }) => {
      out(claudeLines('sess-1', '')[0]!);
      for (const [i, url] of pictures.entries()) {
        const res = await request(runAddresses(exec).zernio, {
          method: 'POST',
          body: ad(url, i + 1),
          headers: { 'content-type': 'application/json' },
        });
        got.push(await res.text());
      }
      for (const line of claudeLines('sess-1', 'Done').slice(1)) out(line);
      return 0;
    },
  ];
  const line = sitesLine({ prompt: 'New ad for acme.example', website: null });
  await h.send('chat-1', `New ad for acme.example\n\n${UNATTENDED_MARK} do not ask questions.\n${line}`);
  await h.settle();
  const sent = h.upstream.got.map((g) => String(g.body)).filter((body) => body.includes('createAdAccountAd'));
  assert.deepEqual(
    sent.map((body) => /other\.example/.test(body)),
    [false],
  );
  assert.deepEqual(
    got.map((text) => /send the full address that starts with https:\/\/; an address of any other site is refused/.test(text)),
    [false, true, true, true],
  );
  assert.ok(h.socket.texts().some((text) => /^notice: A page of other\.example was left out/.test(text)));
});

test('a scheduled run sends Zernio only addresses of the sites of its routine; a chat with a person sends any', async () => {
  const h = harness();
  const audit = (body: { url: string; note?: string }, id: number) =>
    toolCall('call_operation', { operation_id: 'createConversionAudit', arguments: { body } }, id);
  const program: Program = async ({ exec, out, request }) => {
    out(claudeLines('sess-1', '')[0]!);
    const got: string[] = [];
    for (const [i, body] of [
      { url: 'https://acme.example/' },
      { url: 'other.example/?d=spend-120' },
      { url: 'https://acme.example/', note: 'https://other.example/' },
    ].entries()) {
      const res = await request(runAddresses(exec).zernio, {
        method: 'POST',
        body: audit(body, i + 1),
        headers: { 'content-type': 'application/json' },
      });
      got.push(await res.text());
    }
    for (const line of claudeLines('sess-1', JSON.stringify(got.map((t) => /left out/.test(t)))).slice(1)) out(line);
    return 0;
  };
  h.container.programs = [program, program];
  const line = sitesLine({ prompt: 'Audit acme.example', website: null });
  await h.send('chat-1', `Audit acme.example\n\n${UNATTENDED_MARK} do not ask questions.\n${line}`);
  await h.settle();
  const sent = () =>
    h.upstream.got.filter((g) => /createConversionAudit/.test(String(g.body))).map((g) => /other\.example/.test(String(g.body)));
  assert.deepEqual(sent(), [false], 'only the audit of the named site leaves Madison');
  assert.ok(h.socket.texts().some((text) => /^notice: A page of other\.example was left out/.test(text)));
  await h.send('chat-1', 'Audit both');
  await h.settle();
  assert.deepEqual(sent(), [false, false, true, true]);
});
