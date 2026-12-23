// The install the way an agent does it, on a fresh folder, against the fake Zernio API and the fake model (.github/compose-check):
//   node apps/cli/e2e/agent-install.mjs
// With MADISON_CLI_TARBALL (the path of a file that `npm pack` made), it runs that package with npx, as a person runs the published one.
// It needs Docker, and the two images of this checkout under the names that compose.yaml starts (the job cli-agent-install of .github/workflows/ci.yml builds them).
// It checks: the exit codes, `status`, the owner (the key signs in, another key does not), the company name and its commit,
// and that neither the key nor the token is in what the program printed, in `ps` while it ran, in the logs of the services, or in .env (the key).
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { readSetup, signIn } from '../src/agent.mjs'
import { makeArchive } from '../test/helpers.mjs'

const REPO = join(import.meta.dirname, '..', '..', '..')
const KEY = process.env.FAKE_ZERNIO_KEY
if (!KEY) throw new Error('FAKE_ZERNIO_KEY is needed')
// In parts, so that the secret scan does not take it for a real token.
const TOKEN = `${['sk', 'ant'].join('-')}-oat01-${randomBytes(24).toString('hex')}`
const root = mkdtempSync(join(tmpdir(), 'madison agent e2e '))
const dir = join(root, 'fresh')
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}

writeFileSync(join(root, 'zernio.key'), `${KEY}\n`, { mode: 0o600 })
writeFileSync(join(root, 'claude.token'), `${TOKEN}\n`, { mode: 0o600 })
const archive = makeArchive(root)
// The fake services of the compose check, with the paths of this checkout in place of the relative ones.
const overlay = join(root, 'overlay.yaml')
writeFileSync(overlay, readFileSync(join(REPO, '.github/compose-check/compose.yaml'), 'utf8').replaceAll('./.github/', `${REPO}/.github/`))
const env = { ...process.env, COMPOSE_FILE: `compose.yaml:${overlay}`, FAKE_ZERNIO_KEY: KEY }
delete env.MADISON_CLI_TARBALL
delete env.ZERNIO_API_KEY
delete env.CLAUDE_CODE_OAUTH_TOKEN

const TARBALL = process.env.MADISON_CLI_TARBALL
if (TARBALL && !isAbsolute(TARBALL)) throw new Error('MADISON_CLI_TARBALL must be an absolute path')
const cli = (...args) => ({
  args: TARBALL ? ['npx', '--yes', `file:${TARBALL}`, ...args] : ['node', join(REPO, 'apps/cli/bin.mjs'), ...args],
})
function run(args, { sample = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(args[0], args.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let seen = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    // What `ps` shows to every user of this computer while the program runs.
    const timer = sample
      ? setInterval(() => {
          try {
            seen += execFileSync('ps', ['-eww', '-o', 'args='], { encoding: 'utf8' })
          } catch {
            /* a process ended */
          }
        }, 100)
      : null
    child.on('close', (code) => {
      if (timer) clearInterval(timer)
      resolve({ code, out, seen })
    })
  })
}

const install = await run(
  cli(
    'install',
    '--yes',
    '--no-open',
    '--dir',
    dir,
    '--from',
    archive,
    '--company',
    'Agent Co',
    '--zernio-key-file',
    join(root, 'zernio.key'),
    '--claude-token-file',
    join(root, 'claude.token'),
  ).args,
  { sample: true },
)
console.log(install.out.replaceAll(KEY, '<key>').replaceAll(TOKEN, '<token>'))
check(install.code === 0, `install exits 0 (it exited ${install.code})`)
check(/Owner: logged in/.test(install.out), 'install says the owner is logged in')
const url = /Madison is at (http:\/\/127\.0\.0\.1:\d+)/.exec(install.out)?.[1]
check(Boolean(url), 'install prints the address')

const status = await run(cli('status', '--dir', dir).args)
console.log(status.out)
check(status.code === 0, `status exits 0 (it exited ${status.code})`)

if (url) {
  const signed = await signIn({ fetch, url, key: KEY })
  check(signed.ok, 'the key signs in again')
  const setup = signed.ok ? await readSetup({ fetch, url, cookie: signed.cookie }) : null
  check(setup?.zernioKey?.source === 'stored', `the key is stored, sealed (source: ${setup?.zernioKey?.source})`)
  const wrong = await signIn({ fetch, url, key: `${KEY}-another` })
  check(!wrong.ok, 'another key does not sign in: there is one owner')
}

const git = (...a) => execFileSync('git', ['-C', join(dir, 'company'), ...a], { encoding: 'utf8' }).trim()
const yaml = readFileSync(join(dir, 'company', 'madison.yaml'), 'utf8')
check(/^\s+name:\s*["']?Agent Co["']?\s*$/m.test(yaml), 'the company name is in madison.yaml')
check(/^\s+id:\s*["']?agent-co["']?\s*$/m.test(yaml), 'the workspace id comes from it')
check(git('log', '--format=%s').split('\n').length >= 2, 'the name is committed')

const logs = execFileSync('docker', ['compose', 'logs', '--no-color'], { cwd: dir, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
const dotenv = readFileSync(join(dir, '.env'), 'utf8')
check(dotenv.includes(`CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}`), 'setup took the token')
check(!dotenv.includes(KEY), 'the Zernio key is not in .env')
for (const [name, text] of [
  ['what the program printed', install.out + status.out],
  ['ps while it ran', install.seen],
  ['the logs of the services', logs],
]) {
  check(!text.includes(KEY), `the key is not in ${name}`)
  check(!text.includes(TOKEN), `the token is not in ${name}`)
}
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed.`)
  process.exit(1)
}
console.log('\nAll checks passed.')
