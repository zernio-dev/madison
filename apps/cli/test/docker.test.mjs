import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composeVersion, dockerProblem, oldDocker } from '../src/docker.mjs'
import { openCommand, webUrl } from '../src/open.mjs'

const runs = (answers) => (cmd, args) => answers[`${cmd} ${args.join(' ')}`] ?? { status: 1 }

test('compose versions of every shape', () => {
  assert.deepEqual(composeVersion('v2.29.1\n'), [2, 29, 1])
  assert.deepEqual(composeVersion('2.24.0-desktop.1'), [2, 24, 0])
  assert.equal(composeVersion('docker: not found'), null)
})

test('Docker works', () => {
  const run = runs({ 'docker info': { status: 0 }, 'docker compose version --short': { status: 0, stdout: 'v2.26.0\n' } })
  assert.equal(dockerProblem(run, 'linux'), null)
})

test('Docker is missing, stopped, without Compose, or too old: one plain message each', () => {
  assert.match(
    dockerProblem(() => ({ status: null, error: { code: 'ENOENT' } }), 'darwin'),
    /not installed\. Install Docker Desktop, .*mac-install/,
  )
  assert.match(
    dockerProblem(() => ({ status: null, error: { code: 'ENOENT' } }), 'linux'),
    /On a server, Docker Engine: https:\/\/docs\.docker\.com\/engine\/install\/\n.*On a desktop, Docker Desktop: /,
  )
  assert.match(dockerProblem(runs({}), 'linux'), /does not answer\. Start Docker\. .*sudo usermod -aG docker \$USER, then log out, log in/)
  assert.match(dockerProblem(runs({}), 'darwin'), /does not answer\. Start Docker Desktop, and run this again\.$/)
  assert.match(dockerProblem(runs({ 'docker info': { status: 0 } }), 'linux'), /Compose is missing/)
  assert.match(
    dockerProblem(runs({ 'docker info': { status: 0 }, 'docker compose version --short': { status: 0, stdout: '2.25.0' } }), 'linux'),
    /2\.25\.0 is too old/,
  )
})

test('a Docker before 28 gets a warning, and a version that cannot be read gets none', () => {
  const engine = (stdout, status = 0) =>
    oldDocker(runs({ 'docker version --format {{.Server.Version}} {{.Server.Platform.Name}}': { status, stdout } }))
  assert.match(
    engine('27.5.1 Docker Engine - Community\n'),
    /^Docker 27\.5\.1 is old: other machines in your network can reach Madison\. Update Docker to 28 or later\.$/,
  )
  assert.match(engine('20.10.24+dfsg1'), /^Docker 20\.10\.24\+dfsg1 is old/)
  // Docker Desktop, and Podman, which gives its own version.
  const others = ['27.5.1 Docker Desktop 4.37.0 (178610)', '5.4.0 linux/amd64/ubuntu-24.04']
  for (const fine of ['28.0.0', '29.1.3 Docker Engine - Community', '', '<no value> <no value>', 'dev', ...others])
    assert.equal(engine(fine), null, fine)
  assert.equal(engine('27.5.1', 1), null)
})

test('the browser: open on a Mac, xdg-open on Linux, nothing known elsewhere', () => {
  assert.deepEqual(openCommand('darwin', 'http://x'), ['open', ['http://x']])
  assert.deepEqual(openCommand('linux', 'http://x'), ['xdg-open', ['http://x']])
  assert.equal(openCommand('freebsd', 'http://x'), null)
})

test('the address comes from the published port, in both shapes of compose ps, and falls back to 3000', () => {
  const row = { Service: 'web', Publishers: [{ URL: '127.0.0.1', TargetPort: 3100, PublishedPort: 3100 }] }
  assert.equal(webUrl(JSON.stringify(row)), 'http://127.0.0.1:3100')
  assert.equal(webUrl(JSON.stringify([row])), 'http://127.0.0.1:3100')
  assert.equal(webUrl('not json'), 'http://127.0.0.1:3000')
  assert.equal(webUrl(''), 'http://127.0.0.1:3000')
})
