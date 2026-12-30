import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { cloudflareApi, parseJsonc } from '../../scripts/cloud/hyperdrive.mjs';
import { checkWorkersDevOff, limited } from './workers-dev-off.mjs';

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const FILES = [
  'apps/web/wrangler.jsonc',
  'apps/scheduler/wrangler.jsonc',
  'infra/worker/wrangler.jsonc',
  'infra/worker/wrangler.log-sender.jsonc',
];
const configs = FILES.map((file) => parseJsonc(read(file)));
const OFF = { enabled: false, previews_enabled: false };
const ACCOUNT_NAME = 'example-person';

/** Cloudflare's API with the setting of each Worker. `account` null: the token may not read the account's name. */
function cloudflare(workers, account = ACCOUNT_NAME) {
  const fetchImpl = async (url) => {
    const reply = (status, result, errors = []) => new Response(JSON.stringify({ success: status < 400, errors, result }), { status });
    if (url.endsWith('/workers/subdomain'))
      return account ? reply(200, { subdomain: account }) : reply(403, null, [{ code: 10000, message: 'Authentication error' }]);
    const name = /\/workers\/scripts\/([^/]+)\/subdomain$/.exec(url)[1];
    if (Array.isArray(workers[name])) {
      const next = workers[name].shift();
      if (next instanceof Error) throw next;
      if (next === 503) return reply(503, null);
      return reply(200, next);
    }
    if (workers[name] === 'broken') return reply(500, null, [{ code: 10013, message: 'internal error' }]);
    return workers[name]
      ? reply(200, workers[name])
      : reply(404, null, [{ code: 10007, message: 'This Worker does not exist on your account.' }]);
  };
  return cloudflareApi({ token: 'token', accountId: 'account', fetchImpl });
}
/** The old addresses: one answer per request, the last one for all later ones. */
function addresses(...answers) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    return answer.clone();
  };
  return { asked, options: { fetchImpl, tries: 3, wait: async () => {} } };
}
const gone = () => new Response('<h1>There is nothing here yet</h1>', { status: 404 });
const madison = () => new Response('{"status":"ok"}');

test('no Worker of Madison has a workers.dev or a preview address in its config', () => {
  assert.equal(configs.length, 4);
  for (const config of configs) assert.deepEqual([config.name, config.workers_dev, config.preview_urls], [config.name, false, false]);
});

test('the log of each Worker keeps no query of an address', () => {
  for (const { name, observability } of configs)
    assert.deepEqual([name, observability.enabled, observability.redact_query_string], [name, true, true]);
});

test('the deploy checks each of these Workers, and gives the app Worker its domain in every case', () => {
  const workflow = read('.github/workflows/cloud-deploy.yml');
  const checked = [...workflow.matchAll(/workers-dev-off\.mjs ([a-z -]+)\n/g)].flatMap(([, names]) => names.split(' '));
  assert.deepEqual(checked.sort(), configs.map((config) => config.name).sort());
  assert.match(workflow, /wrangler deploy --no-experimental-provision --secrets-file "\$secrets_file" "\$\{vars\[@\]\}" --domain "\$host"/);
});

test('all off and no answer: a line for each, without the address', async () => {
  const { asked, options } = addresses(gone());
  const lines = await checkWorkersDevOff(cloudflare({ madison: OFF, 'madison-workspace': OFF }), ['madison', 'madison-workspace'], options);
  assert.equal(lines.length, 4);
  assert.equal(asked.length, 2);
  assert.doesNotMatch(lines.join('\n'), new RegExp(`${ACCOUNT_NAME}|::warning::`));
});

test('an address or a preview address that is on stops the run, and so does an answer that does not say it', async () => {
  for (const setting of [{ enabled: false }, {}])
    await assert.rejects(
      checkWorkersDevOff(cloudflare({ madison: setting }), ['madison'], addresses(gone()).options),
      /did not say whether madison/,
    );
  for (const setting of [
    { enabled: true, previews_enabled: false },
    { enabled: false, previews_enabled: true },
  ])
    await assert.rejects(
      checkWorkersDevOff(cloudflare({ madison: setting }), ['madison'], addresses(gone()).options),
      /madison has a workers\.dev address/,
    );
  await assert.rejects(checkWorkersDevOff(cloudflare({ madison: 'broken' }), ['madison'], addresses(gone()).options), /HTTP 500/);
});

test('a short failure of the API is asked again', async () => {
  const lines = await checkWorkersDevOff(
    cloudflare({ madison: [503, new TypeError('fetch failed'), OFF] }),
    ['madison'],
    addresses(gone()).options,
  );
  assert.equal(lines[0], 'madison: workers.dev and preview addresses are off');
});

test('the API is asked three times at most, and a refusal is not asked again', async () => {
  const silent = [503, 503, 503, OFF];
  await assert.rejects(
    checkWorkersDevOff(cloudflare({ madison: silent }), ['madison'], addresses(gone()).options),
    /setting of madison could not be read: .*HTTP 503/,
  );
  assert.deepEqual(silent, [OFF]);
  let asked = 0;
  const refused = async () => {
    asked += 1;
    throw Object.assign(new Error('HTTP 403'), { status: 403 });
  };
  await assert.rejects(checkWorkersDevOff(refused, ['madison'], addresses(gone()).options), /HTTP 403/);
  assert.equal(asked, 1);
});

test('an API that stays silent, or stops in the middle of its answer, is an error after the time limit', async () => {
  const server = createServer((request, response) => {
    if (request.url === '/whole') return response.end('{"success":true}');
    if (request.url === '/half') response.write('{"success":');
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const at = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await (await limited(5000)(`${at}/whole`)).json(), { success: true });
    await assert.rejects(limited(200)(`${at}/silent`), { name: 'TimeoutError' });
    await assert.rejects(limited(200)(`${at}/half`), { name: 'TimeoutError' });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the workflow: the check comes after the health check and also when that one fails, and the smoke test runs also when it is red', () => {
  const workflow = read('.github/workflows/cloud-deploy.yml');
  const [health, check, smoke] = ['name: Smoke check\n', 'name: No address on workers.dev\n', 'name: No login of the deploy is left\n'].map(
    (text) => workflow.indexOf(text),
  );
  assert.ok(health > 0 && health < check && check < smoke);
  assert.match(workflow.slice(check, smoke), /if: \$\{\{ !cancelled\(\) && steps\.health\.outcome != 'skipped' \}\}/);
  assert.match(workflow.slice(smoke, smoke + 400), /if: \$\{\{ !cancelled\(\) && steps\.health\.outputs\.url != '' \}\}/);
});

test('a CLOUD_URL on workers.dev stops the deploy before the database changes', () => {
  const workflow = read('.github/workflows/cloud-deploy.yml');
  const refusal = workflow.indexOf('if [[ "$CLOUD_URL" == *.workers.dev ]]; then');
  assert.ok(refusal > 0 && refusal < workflow.indexOf('name: Migrate the database\n'));
  assert.match(workflow.slice(refusal), /^[^\n]+\n +echo "::error::[^\n]+\n +exit 1\n +fi\n/);
});

test('the app at the old address: asked again, then a warning without the address', async () => {
  const slow = addresses(madison(), madison(), gone());
  assert.doesNotMatch((await checkWorkersDevOff(cloudflare({ madison: OFF }), ['madison'], slow.options)).join('\n'), /::warning::/);
  assert.equal(slow.asked.length, 3);
  const lines = (await checkWorkersDevOff(cloudflare({ madison: OFF }), ['madison'], addresses(madison()).options)).join('\n');
  assert.match(lines, /::warning::madison still answers as Madison/);
  assert.doesNotMatch(lines, new RegExp(ACCOUNT_NAME));
});

test('no DNS name any more is no answer; a Worker that is not deployed is passed over', async () => {
  const { asked, options } = addresses(new TypeError('fetch failed'));
  const lines = await checkWorkersDevOff(cloudflare({ madison: OFF }), ['madison', 'madison-workspace'], options);
  assert.deepEqual(lines, [
    'madison: workers.dev and preview addresses are off',
    'madison-workspace: not deployed',
    'madison: the old address does not answer as Madison',
  ]);
  assert.equal(asked.length, 1);
});

test('a token that cannot read the account name still checks the settings', async () => {
  const { asked, options } = addresses(gone());
  const lines = await checkWorkersDevOff(cloudflare({ madison: OFF }, null), ['madison'], options);
  assert.match(lines.at(-1), /were not asked/);
  assert.equal(asked.length, 0);
});
