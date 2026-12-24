import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const FOLDER = new URL('../workflows/', import.meta.url);
const WORKFLOWS = readdirSync(FOLDER).map((name) => [name, readFileSync(new URL(name, FOLDER), 'utf8')]);
const WORKFLOW = Object.fromEntries(WORKFLOWS)['cloud-deploy.yml'];
const code = (text) => text.replaceAll(/^\s*#.*$/gm, '').replaceAll(/\\\n\s*/g, '');

test('no workflow lets a deploy of a Worker create a queue or a bucket', () => {
  const deploys = WORKFLOWS.flatMap(([name, text]) =>
    code(text)
      .split('\n')
      .filter((line) => /wrangler (versions )?(deploy|upload)\b/.test(line))
      .map((line) => `${name}: ${line.trim()}`),
  );
  assert.equal(deploys.length, 3);
  for (const line of deploys) assert.match(line, /wrangler deploy --no-experimental-provision /, line);
  for (const [name, text] of WORKFLOWS)
    assert.doesNotMatch(code(text), /wrangler (queues|r2 bucket) create|experimental-provision[= ]true/, name);
});

test('cloud-deploy.yml: a missing queue stops the run before anything changes, for the configs of all three Workers', () => {
  const deploy = code(WORKFLOW.slice(WORKFLOW.indexOf('\n  deploy:\n')));
  const check = deploy.indexOf('hyperdrive.mjs missing-queues "${configs[@]}"');
  assert.ok(check > 0);
  for (const step of ['hyperdrive.mjs limit', 'migrate.ts', 'wrangler deploy']) assert.ok(deploy.indexOf(step) > check, step);
  const step = deploy.slice(deploy.lastIndexOf('- name:', check), check);
  assert.match(step, /find apps\/web\/dist -name wrangler\.json -print0/);
  assert.match(step, /configs\+=\(infra\/worker\/wrangler\.jsonc apps\/scheduler\/wrangler\.jsonc\)/);
  assert.doesNotMatch(step, /continue-on-error|if:/);
});
