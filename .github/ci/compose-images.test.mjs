import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** The services of a compose file: [name, its lines]. */
function services(path) {
  const [, block] = read(path).split(/^services:\n/m);
  assert.ok(block, `${path} has no services`);
  return block
    .split(/^\S/m)[0]
    .split(/^(?= {2}[\w-]+:)/m)
    .filter((part) => /^ {2}[\w-]+:/.test(part))
    .map((part) => [/^ {2}([\w-]+):/.exec(part)[1], part]);
}

/** The services of compose.yaml that run an image of Madison, and which one: web or agent. */
function madisonServices() {
  const found = {};
  for (const [name, part] of services('compose.yaml')) {
    if (/^ {4}(<<: \*app$|image: .*madison-web)/m.test(part)) found[name] = 'web';
    else if (/^ {4}image: (\*agent-image$|.*madison-agent)/m.test(part)) found[name] = 'agent';
    else assert.match(part, /^ {4}image: [\w.]+\//m, `This test cannot see which image the service ${name} of compose.yaml runs`);
  }
  return found;
}

/** The services of a file that puts other images in place, by the anchor that each one has: web or agent. */
const replaced = (path) => Object.fromEntries(services(path).map(([name, part]) => [name, /^ {2}[\w-]+: [&*](\w+)/.exec(part)?.[1]]));

// Without it, Docker asks the registry for the version of compose.yaml, which is not published before its release.
for (const path of ['.github/compose-check/images.yaml', 'compose.build.yaml']) {
  test(`${path} puts an image in place for each service of compose.yaml that runs one of Madison's`, () => {
    const services = madisonServices();
    assert.ok(Object.keys(services).length >= 4);
    assert.deepEqual(
      replaced(path),
      services,
      `Add or correct the service in ${path}: each service of compose.yaml with an image of Madison must be there`,
    );
  });
}

test('a command of a chat cannot start processes without end: the agent container has a limit', () => {
  const agent = services('compose.yaml').find(([name]) => name === 'agent')[1];
  assert.match(agent, /^ {4}pids_limit: 4096$/m);
});
