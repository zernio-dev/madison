import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const WORKFLOWS = new URL('../workflows/', import.meta.url);

/** The jobs with `id-token: write`, as `file job`. A right above the jobs counts for every job: `file (all)`. */
function withIdToken(file, text) {
  const lines = text.replace(/^ *#.*\n/gm, '');
  const [head, jobs] = [lines.slice(0, lines.indexOf('\njobs:\n')), lines.slice(lines.indexOf('\njobs:\n') + 7)];
  const right = /\bid-token["']?: *["']?write|permissions: *["']?write-all/;
  return [
    ...(right.test(head) ? [`${file} (all)`] : []),
    ...jobs
      .split(/^ {2}(?=[\w-]+:\n)/m)
      .filter((job) => right.test(job))
      .map((job) => `${file} ${job.slice(0, job.indexOf(':'))}`),
  ];
}

test('only the job that publishes the npm package may ask for an id token', () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));
  assert.deepEqual(
    files.flatMap((file) => withIdToken(file, readFileSync(new URL(file, WORKFLOWS), 'utf8'))),
    ['publish-cli.yml publish'],
  );
});

test('the right is found in a job, above the jobs, on one line and as write-all', () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  const check = '  check:\n';
  assert.deepEqual(withIdToken('a', text.replace(check, `${check}    permissions: { contents: read, id-token: write }\n`)), [
    'a check',
    'a publish',
  ]);
  assert.deepEqual(withIdToken('a', text.replace('\njobs:\n', '\npermissions: write-all\n\njobs:\n')), ['a (all)', 'a publish']);
});

test('that job, and no other job of its workflow, has the environment npm', () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  const publish = text.indexOf('\n  publish:\n');
  assert.equal(text.slice(0, publish).includes('\n    environment:'), false);
  assert.equal(
    text
      .slice(publish)
      .match(/^ {4}environment: .*$/gm)
      ?.join(),
    '    environment: npm',
  );
});

/** The steps of the job `publish`, as `{ name, text }`. */
const publishSteps = () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  return text
    .slice(text.indexOf('\n  publish:\n'))
    .split(/^ {6}- /m)
    .slice(1)
    .map((step) => ({ name: /^(?:name|uses): (.*)$/m.exec(step)?.[1], text: step }));
};

test('the job stops before npm when the steps on npmjs.com are not done for the version', () => {
  const steps = publishSteps();
  const at = steps.findIndex(({ name }) => name === 'The steps on npmjs.com are done for this version');
  const publish = steps.findIndex(({ text }) => /npm publish --access/.test(text));
  assert.ok(at >= 0 && at < publish);
  assert.equal(steps.filter(({ text }) => /npm publish --access/.test(text)).length, 1);
  assert.doesNotMatch(steps[at].text, /^ {8}(if|continue-on-error):/m);
  assert.match(steps[at].text, /READY_FOR: \$\{\{ vars\.MADISON_NPM_READY_FOR \}\}/);
  const script = steps[at].text.split('run: |\n')[1];
  const run = (READY_FOR, VERSION) =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', script], { encoding: 'utf8', env: { READY_FOR, VERSION } });
  assert.equal(run('1.2.3', '1.2.3').status, 0);
  for (const [ready, version] of [
    ['', '1.2.3'],
    ['1.2.2', '1.2.3'],
    ['true', '1.2.3'],
    ['v1.2.3', '1.2.3'],
    ['', ''],
  ]) {
    const { status, stdout } = run(ready, version);
    assert.equal(status, 1, `${ready} for ${version}`);
    assert.match(stdout, /^::error::.*Nothing was published.*the npm guide/);
  }
});

test('only a publish that npm refused shows what to do, after it', () => {
  const steps = publishSteps();
  assert.match(steps.at(-1).text, /^ {8}if: failure\(\) && steps\.npm\.outcome == 'failure'$/m);
  assert.match(steps.at(-2).text, /^ {8}id: npm$/m);
  assert.match(steps.at(-1).text, /environment npm/);
});
