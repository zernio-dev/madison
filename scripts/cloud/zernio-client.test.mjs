import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CALLBACKS, ghWith, run, SCOPES } from './zernio-client.mjs';

const SECRET = 'a-secret-that-nobody-may-see';
const MANAGE = 'a-registration-token';
const json = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status });

/** A GitHub environment and a Zernio in memory. `fail`: the `gh` call or the Zernio route that gives an error. */
function world({ variables = {}, secrets = [], fail = null, answer = 'y', registered = {} } = {}) {
  const state = { variables: { CLOUD_URL: 'https://app.example.test', ...variables }, secrets: new Map(secrets), clients: new Map() };
  const said = [];
  const asked = [];
  const gh = (args, input) => {
    const [what, does, name] = args;
    if (fail === `${what} ${does} ${name}`) throw new Error(`refused, and it repeats ${SECRET}`);
    if (what === 'repo') return 'an-org/a-repo';
    assert.deepEqual(args.slice(args.indexOf('--env'), args.indexOf('--env') + 4), ['--env', 'production', '--repo', 'an-org/a-repo']);
    assert.ok(!args.join(' ').includes(SECRET), 'a secret in the arguments of a command');
    if (does === 'list')
      return JSON.stringify(
        what === 'variable'
          ? Object.entries(state.variables).map(([key, value]) => ({ name: key, value }))
          : [...state.secrets.keys()].map((key) => ({ name: key })),
      );
    if (what === 'secret' && does === 'set') state.secrets.set(name, input);
    else if (what === 'secret') state.secrets.delete(name);
    else if (does === 'set') state.variables[name] = input;
    else delete state.variables[name];
    return '';
  };
  const fetch = async (url, init) => {
    const { pathname, origin } = new URL(url);
    assert.equal(origin, 'https://zernio.test');
    assert.equal(init.redirect, 'manual');
    if (fail === pathname) return json(500, { error: 'server_error' });
    if (pathname === '/api/oauth/register') {
      const body = JSON.parse(init.body);
      const id = `client-${state.clients.size + 1}`;
      state.clients.set(id, body);
      return json(201, { ...body, client_id: id, client_secret: SECRET, registration_access_token: MANAGE, ...registered });
    }
    if (pathname === '/api/oauth/token') {
      const [id, secret] = Buffer.from(init.headers.Authorization.slice(6), 'base64').toString().split(':');
      return json(400, { error: state.clients.has(id) && secret === SECRET ? 'invalid_grant' : 'invalid_client' });
    }
    assert.equal(init.method, 'DELETE');
    assert.equal(init.headers.Authorization, `Bearer ${MANAGE}`);
    state.clients.delete(pathname.split('/').at(-1));
    return json(204, null);
  };
  const ask = async (question) => {
    asked.push(question);
    return answer;
  };
  const go = (options = {}) => run({ zernioUrl: 'https://zernio.test', gh, ask, say: (line) => said.push(line), fetch, ...options });
  return { state, said, asked, go };
}

test('registers once, stores the two secrets, and a second run finds it and changes nothing', async () => {
  const w = world();
  assert.equal(await w.go(), 0);
  assert.equal(w.asked.length, 1);
  assert.deepEqual(
    [...w.state.secrets],
    [
      ['ZERNIO_LOGIN_CLIENT_ID', 'client-1'],
      ['ZERNIO_LOGIN_CLIENT_SECRET', SECRET],
    ],
  );
  const [client] = w.state.clients.values();
  assert.deepEqual(
    client.redirect_uris,
    CALLBACKS.map((path) => `https://app.example.test${path}`),
  );
  assert.equal(client.scope, SCOPES);
  assert.equal(client.token_endpoint_auth_method, 'client_secret_basic');

  assert.equal(await w.go(), 0);
  assert.equal(w.state.clients.size, 1);
  assert.equal(w.asked.length, 1);
  assert.match(w.said.at(-1), /nothing to do/);
  assert.ok(!w.said.join('\n').includes(SECRET) && !w.said.join('\n').includes(MANAGE));
  assert.ok(!JSON.stringify(w.state.variables).includes(SECRET));
});

test('says first what it does, and changes nothing without a yes', async () => {
  for (const answer of ['', 'n', 'maybe']) {
    const w = world({ answer });
    assert.equal(await w.go(), 1);
    assert.equal(w.state.clients.size + w.state.secrets.size, 0);
    assert.match(w.said.join('\n'), /production of an-org\/a-repo[\s\S]*ads:write[\s\S]*Nothing was changed/);
  }
});

for (const [name, fail, registered] of [
  ['Zernio does not take the new client', '/api/oauth/token', {}],
  ['Zernio gave fewer rights', null, { scope: 'accounts:read email' }],
  ['Zernio gave another address', null, { redirect_uris: ['https://elsewhere.test/'] }],
  ['the first secret is not stored', 'secret set ZERNIO_LOGIN_CLIENT_ID', {}],
  ['the second secret is not stored', 'secret set ZERNIO_LOGIN_CLIENT_SECRET', {}],
  ['the note is not stored', 'variable set ZERNIO_LOGIN_CLIENT', {}],
])
  test(`takes everything back when ${name}, and prints no secret`, async () => {
    const w = world({ fail, registered });
    assert.equal(await w.go(), 1);
    assert.equal(w.state.clients.size, 0);
    assert.equal(w.state.secrets.size, 0);
    assert.deepEqual(Object.keys(w.state.variables), ['CLOUD_URL']);
    assert.ok(!w.said.join('\n').includes(SECRET) && !w.said.join('\n').includes(MANAGE));
    assert.equal(w.said.at(-1), 'You can run it again.');
  });

for (const [name, afterSteps, stored] of [
  ['before the first secret', 1, 0],
  ['between the two secrets', 2, 1],
])
  test(`Ctrl-C ${name}: takes everything back`, async () => {
    const w = world();
    let asked = 0;
    let most = 0;
    const stopped = () => ((most = Math.max(most, w.state.secrets.size)), ++asked > afterSteps);
    assert.equal(await w.go({ stopped }), 1);
    assert.equal(most, stored);
    assert.equal(w.state.clients.size + w.state.secrets.size, 0);
    assert.deepEqual(Object.keys(w.state.variables), ['CLOUD_URL']);
    assert.ok(w.said.includes('Stopped: you stopped it. Taking back what this run did.'));
  });

test('a refused registration, and an environment without its address, change nothing', async () => {
  const refused = world({ fail: '/api/oauth/register' });
  assert.equal(await refused.go(), 1);
  assert.equal(refused.state.secrets.size, 0);
  // No answer is no proof that nothing was made there: it says so.
  const silent = world();
  assert.equal(await silent.go({ fetch: () => Promise.reject(new Error('timed out')) }), 1);
  assert.equal(silent.state.secrets.size, 0);
  assert.match(silent.said.at(-1), /may have registered a client/);
  const none = world({ variables: { CLOUD_URL: '' } });
  assert.equal(await none.go(), 1);
  assert.equal(none.asked.length, 0);
});

test('never replaces a client by itself: only --replace does, and says what it costs', async () => {
  const secrets = [
    ['ZERNIO_LOGIN_CLIENT_ID', 'old'],
    ['ZERNIO_LOGIN_CLIENT_SECRET', 'old'],
  ];
  const noNote = world({ secrets });
  assert.equal(await noNote.go(), 1);
  assert.equal(noNote.asked.length + noNote.state.clients.size, 0);

  const record = { id: 'old', at: '2026-12-21', callbacks: ['https://old.example.test/'], scope: SCOPES };
  const moved = world({ secrets, variables: { ZERNIO_LOGIN_CLIENT: JSON.stringify(record) } });
  assert.equal(await moved.go(), 1);
  assert.match(moved.said.at(-1), /other addresses/);
  assert.equal(moved.state.clients.size, 0);

  assert.equal(await moved.go({ replace: true }), 0);
  assert.match(moved.said.join('\n'), /every workspace that is connected must connect Zernio again/);
  assert.equal(moved.state.secrets.get('ZERNIO_LOGIN_CLIENT_ID'), 'client-1');
});

test('asks for the rights that the app asks for, and gives `gh` a value on its input only', () => {
  const app = readFileSync(new URL('../../packages/core/madison/zernio-login/client.ts', import.meta.url), 'utf8');
  assert.equal(/ZERNIO_LOGIN_SCOPES = '([^']+)'/.exec(app)?.[1], SCOPES);
  const calls = [];
  ghWith((...call) => (calls.push(call), { status: 0, stdout: 'ok\n', stderr: '' }))(['secret', 'set', 'X'], SECRET);
  assert.deepEqual(calls[0].slice(0, 2), ['gh', ['secret', 'set', 'X']]);
  assert.equal(calls[0][2].input, SECRET);
});
