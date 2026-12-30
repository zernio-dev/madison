// Run: node --test scripts/cloud/log-sender.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { attached, stateOf, tailsOf } from './log-sender.mjs';

const SCRIPT = fileURLToPath(new URL('./log-sender.mjs', import.meta.url));
const WORKFLOW = readFileSync(new URL('../../.github/workflows/cloud-deploy.yml', import.meta.url), 'utf8');
const URL_SET = 'https://logs.example/in?a=1';
const TOKEN = 'fake-token-value';
const run = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });

test('on only with both settings, and right ones', () => {
  assert.deepEqual(stateOf({ url: URL_SET, token: TOKEN }), { on: true, why: null });
  assert.deepEqual(stateOf({ url: '', token: '' }), { on: false, why: null });
  for (const wrong of [
    { url: URL_SET },
    { token: TOKEN },
    { url: 'http://logs.example/in', token: TOKEN },
    { url: 'https://a:b@logs.example/in', token: TOKEN },
    { url: 'logs.example', token: TOKEN },
    { url: `${URL_SET}\n`, token: TOKEN },
    { url: URL_SET, token: `${TOKEN}\n` },
  ]) {
    const { on, why } = stateOf(wrong);
    assert.equal(on, false);
    assert.doesNotMatch(why, /logs\.example|fake-token/);
  }
});

test('state prints on or off, and a wrong setting is a warning without its value', () => {
  const on = run(['state'], { WORKER_SECRET_LOG_DESTINATION_URL: URL_SET, WORKER_SECRET_LOG_DESTINATION_TOKEN: TOKEN });
  assert.deepEqual([on.status, on.stdout, on.stderr], [0, 'on\n', '']);
  const off = run(['state'], {});
  assert.deepEqual([off.status, off.stdout, off.stderr], [0, 'off\n', '']);
  const wrong = run(['state'], { WORKER_SECRET_LOG_DESTINATION_URL: 'http://logs.example', WORKER_SECRET_LOG_DESTINATION_TOKEN: TOKEN });
  assert.deepEqual([wrong.status, wrong.stdout], [0, 'off\n']);
  assert.match(wrong.stderr, /^::warning::/);
  assert.doesNotMatch(wrong.stderr, /logs\.example|fake-token/);
});

test('a config gets the log sender, loses it, or stays as it was', () => {
  const config = { name: 'madison', vars: { A: '1' } };
  const ours = { service: 'madison-log-sender' };
  const other = { service: 'their-own' };
  assert.deepEqual(attached(config, { on: true, live: [] }), { ...config, tail_consumers: [ours] });
  assert.deepEqual(attached(config, { on: true, live: [ours] }), { ...config, tail_consumers: [ours] });
  // An empty list: without the field the Worker would keep its earlier one.
  assert.deepEqual(attached(config, { on: false, live: [ours] }), { ...config, tail_consumers: [] });
  assert.equal(attached(config, { on: false, live: [] }), config);
  // The tail Worker of somebody else stays, from the config or from the live Worker.
  assert.deepEqual(attached(config, { on: true, live: [other] }).tail_consumers, [other, ours]);
  assert.deepEqual(attached(config, { on: false, live: [other, ours] }).tail_consumers, [other]);
  assert.equal(attached(config, { on: false, live: [other] }), config);
  const own = { ...config, tail_consumers: [other] };
  assert.deepEqual(attached(own, { on: true, live: [] }).tail_consumers, [other, ours]);
  assert.deepEqual(attached(own, { on: false, live: [ours] }).tail_consumers, [other]);
});

test('a Worker that does not exist is no error, and another failure is one', async () => {
  const api =
    (error, settings = {}) =>
    async () => {
      if (error) throw error;
      return settings;
    };
  assert.deepEqual(await tailsOf(api(), 'madison'), []);
  const tails = [{ service: 'a', environment: null, namespace: null }];
  assert.deepEqual(await tailsOf(api(null, { tail_consumers: tails }), 'madison'), [{ service: 'a' }]);
  assert.equal(await tailsOf(api(Object.assign(new Error('no'), { status: 404 })), 'madison'), null);
  await assert.rejects(tailsOf(api(Object.assign(new Error('no'), { status: 403 })), 'madison'));
});

/** `attach` on one config, with this body as the answer of the platform (null: no connection). */
function attach(answer, on) {
  const folder = mkdtempSync(join(tmpdir(), 'log-sender-'));
  try {
    const path = join(folder, 'wrangler.json');
    writeFileSync(path, BEFORE);
    const fake = answer
      ? `async()=>new Response(${JSON.stringify(JSON.stringify(answer.body))},{status:${answer.status}})`
      : `async()=>{throw new TypeError('fetch failed')}`;
    const preload = `data:text/javascript,${encodeURIComponent(`globalThis.fetch=${fake}`)}`;
    const { status, stdout } = spawnSync(process.execPath, ['--import', preload, SCRIPT, 'attach', path], {
      env: { LOG_DESTINATION: on, CLOUDFLARE_API_TOKEN: 'fake', CLOUDFLARE_ACCOUNT_ID: 'fake' },
      encoding: 'utf8',
    });
    return { status, stdout, config: readFileSync(path, 'utf8') };
  } finally {
    rmSync(folder, { recursive: true });
  }
}
const BEFORE = '{"name":"madison"}';

test('attach writes the configs only when the log sender is there, and no failure stops the run', () => {
  const there = { status: 200, body: { success: true, errors: [], result: { tail_consumers: [{ service: 'madison-log-sender' }] } } };
  const missing = { status: 404, body: { success: false, errors: [{ code: 10007, message: 'no such Worker' }], result: null } };
  const on = attach(there, 'on');
  assert.deepEqual([on.status, JSON.parse(on.config).tail_consumers], [0, [{ service: 'madison-log-sender' }]]);
  const off = attach(there, 'off');
  assert.deepEqual([off.status, JSON.parse(off.config).tail_consumers], [0, []]);
  // The step before did not end, so its output is empty: a log sender that works is not taken away.
  const unknown = attach(there, '');
  assert.deepEqual([unknown.status, unknown.config], [0, BEFORE]);
  assert.match(unknown.stdout, /^::warning::/);
  for (const value of ['on', 'off']) assert.deepEqual([attach(missing, value).status, attach(missing, value).config], [0, BEFORE]);
  const silent = attach(null, 'on');
  assert.deepEqual([silent.status, silent.config], [0, BEFORE]);
  assert.match(silent.stdout, /^::warning::/);
});

test('the workflow: nothing of the log sender stops a deploy, and it comes before the three Workers', () => {
  const at = (name) => {
    const start = WORKFLOW.indexOf(`      - name: ${name}\n`);
    assert.ok(start > 0, name);
    return start;
  };
  const step = (name) => WORKFLOW.slice(at(name), WORKFLOW.indexOf('\n      - name: ', at(name) + 1));
  assert.ok(at('Deploy the log sender') < at('Give the Workers their log sender'));
  assert.ok(at('Give the Workers their log sender') < at('Deploy the workspace Worker'));
  for (const name of ['Deploy the log sender', 'Give the Workers their log sender', 'No address on workers.dev for the log sender'])
    assert.match(step(name), /\n        continue-on-error: true\n/);
  assert.doesNotMatch(step('No address on workers.dev'), /madison-log-sender/);
  assert.match(step('Deploy the scheduler Worker'), /log-sender\.mjs attach wrangler\.deploy\.json /);
  // The first step stops the run when a setting is missing: these two are optional.
  assert.doesNotMatch(step("Check the environment's secrets and variables"), /LOG_DESTINATION/);
});

test('no config of a Worker names the log sender: a deploy without the setting is as before', () => {
  for (const dir of ['apps/web', 'apps/scheduler', 'infra/worker']) {
    assert.doesNotMatch(readFileSync(new URL(`../../${dir}/wrangler.jsonc`, import.meta.url), 'utf8'), /tail_consumers|log-sender/);
  }
});
