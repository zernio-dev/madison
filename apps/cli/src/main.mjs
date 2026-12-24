// `madison`: installs Madison from a release, starts it, and opens it in the browser, which asks for the rest (the Zernio key, the
// company name, an Anthropic API key, and what to do with the data of an earlier Madison), or (with --yes) finishes the set-up with
// no browser, for an agent. The work of the install itself is done by the release's own `scripts/setup`: the secrets, the company
// folder, the checks. This program gets the files, checks Docker, and calls it. It never reads or prints `.env`, and a secret
// never goes in a command line.

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { constants, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  brainIsExample,
  brandProblem,
  buildBrainFromWebsite,
  decideStarterRules,
  importBrainZip,
  readProviderSecrets,
  readSecrets,
  readSetup,
  saveStep,
  signIn,
  websiteProblem,
  withoutSecrets,
} from './agent.mjs'
import { HELP, parseArgs } from './args.mjs'
import { ArchiveError, MARKER, VERSION_IN_COMPOSE, archiveUrl, check, download, extract, inspect, latestVersion } from './archive.mjs'
import { COMMAND, quoted } from './command.mjs'
import { compare, dockerCheck, oldDocker } from './docker.mjs'
import { openCommand, webUrl } from './open.mjs'

/** A regular file is at `path`. */
const isFile = (path) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

class Stop extends Error {
  constructor(message, code = 1) {
    super(message)
    this.code = code
  }
}

/** The things that touch the computer, in one place so that the tests can replace them. */
export const real = {
  platform: process.platform,
  uid: process.getuid?.() ?? null,
  env: process.env,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  /** Runs a program and gives its answer back (nothing shows). */
  run: (cmd, args, options = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...options }),
  /**
   * Runs a program that shows itself and may ask the person; gives its exit code. Ctrl-C is for that program: setup waits for the
   * browser and takes Ctrl-C as "stop waiting", so this program does not end with it.
   */
  show: (cmd, args, options = {}) => {
    const keep = () => {}
    process.on('SIGINT', keep)
    try {
      const { status, signal } = spawnSync(cmd, args, { stdio: 'inherit', ...options })
      return status ?? (signal ? 128 + constants.signals[signal] : 1)
    } finally {
      // After the signal that came while the program ran has been taken.
      setTimeout(() => process.off('SIGINT', keep), 500).unref()
    }
  },
  fetch: (...args) => fetch(...args),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  /** The release of this program, and the hashes of its files: release-files.mjs writes them in the npm package. A copy of the repository has none. */
  own: () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const list = new URL('release-files.json', import.meta.url)
    return { version, files: existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')).files : null }
  },
}

/** The version that a folder's `compose.yaml` starts: `${MADISON_VERSION:-0.1.0}`. */
function installedVersion(dir) {
  try {
    return VERSION_IN_COMPOSE.exec(readFileSync(join(dir, 'compose.yaml'), 'utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

const parts = (v) => v.split('.').map(Number)
const has = (dir, file) => existsSync(join(dir, file))

/**
 * What a folder is: `release` (made by this program, complete), `partial` (made by it, stopped halfway), `clone` (Madison files that
 * it did not make, such as a git clone), `empty` (no folder, or nothing in it), or `other`.
 */
function folderState(dir) {
  if (!existsSync(dir)) return 'empty'
  const complete = has(dir, 'compose.yaml') && has(dir, join('scripts', 'setup'))
  if (has(dir, MARKER)) return complete ? 'release' : 'partial'
  if (complete) return 'clone'
  return readdirSync(dir).length === 0 ? 'empty' : 'other'
}

const DEFAULT_FOLDER = join(homedir(), 'madison')
const folderOf = (opts, ctx) => resolve(opts.dir ?? ctx.env.MADISON_DIR ?? DEFAULT_FOLDER)

/** The command that a text names, for the Madison in `dir`: without the folder it would look in the default one. */
const again = (ctx, dir, verb = '') =>
  `${COMMAND}${verb === 'update' && COMMAND.startsWith('npx ') ? '@latest' : ''}${verb && ` ${verb}`}${dir === DEFAULT_FOLDER && !ctx.env.MADISON_DIR ? '' : ` --dir ${quoted(dir)}`}`

/** `ctx.run` with an environment that holds none of the secrets of this run. */
const quiet =
  (ctx) =>
  (cmd, args, options = {}) =>
    ctx.run(cmd, args, { env: withoutSecrets(ctx.env), ...options })

/** Opens `url` in the browser when the system has a way. True when it did. */
function openUrl(ctx, url) {
  const cmd = openCommand(ctx.platform, url, ctx.env)
  return cmd ? ctx.run(cmd[0], cmd[1], { stdio: 'ignore' }).status === 0 : false
}

function needTools(ctx, opts = {}) {
  const problem = dockerCheck(quiet(ctx), ctx.platform)
  if (problem) {
    // The page of Docker Desktop, for a person: never for an agent. The address is one of this program, not one of input.
    if (problem.download && opts.open && !opts.yes) openUrl(ctx, problem.download)
    throw new Stop(problem.message)
  }
  if (quiet(ctx)('bash', ['--version']).status !== 0) throw new Stop('The program `bash` is missing, and the install needs it.')
}

/** The install also needs git (the company folder is a git repository), and, on Linux, the user 1000 (the images are made for it). */
function needInstallTools(ctx, opts) {
  // First, before Docker: scripts/setup refuses root anyway, also in a clone.
  if (ctx.platform === 'linux' && ctx.uid === 0)
    throw new Stop(
      'Run this as the normal user with the id 1000, not as root. `id -nu 1000` says its name; if there is none, make one (adduser madison). If git or Docker is missing, install it now, as root (Docker: https://docs.docker.com/engine/install/). Let that user run Docker (usermod -aG docker <its name>), log in as that user, and run this again.',
    )
  needTools(ctx, opts)
  if (quiet(ctx)('git', ['--version']).status !== 0)
    throw new Stop('The program `git` is missing, and the install needs it: Madison keeps your company folder in a git repository.')
  if (ctx.platform === 'linux' && ctx.uid !== null && ctx.uid !== 1000 && ctx.env.MADISON_UID !== String(ctx.uid))
    throw new Stop(
      `The ready-made images are for the user 1000, and you are user ${ctx.uid}. Install from a clone, which builds the images on this computer: https://github.com/zernio-dev/madison/blob/main/docs/user/self-hosting.md#start-from-a-clone . Or set MADISON_UID=${ctx.uid} when images for your user are on this computer.`,
    )
  const warning = ctx.platform === 'linux' ? oldDocker(quiet(ctx)) : null
  if (warning) ctx.err(warning)
}

/** The bytes of the release archive: downloaded, or read from `--from` (the tests). Nothing is written yet. */
async function getArchive(ctx, opts, version) {
  ctx.out(opts.from ? 'Reading the archive ...' : `Getting Madison ${version} ...`)
  if (opts.from) return readFileSync(opts.from)
  const buffer = await download(archiveUrl(version), { fetch: ctx.fetch })
  const own = ctx.own()
  check(buffer, version, own.version === version ? own.files : null)
  return buffer
}

/** Puts the files of a checked archive in `dir`. Returns the version of the files. */
const putRelease = (buffer, dir) => extract(buffer, dir).version

function webAddress(ctx, dir, { strict = false } = {}) {
  const ps = ctx.run('docker', ['compose', 'ps', '--format', 'json', 'web'], { cwd: dir, env: withoutSecrets(ctx.env) })
  const url = webUrl(ps.status === 0 ? ps.stdout : '', { strict })
  // A key is sent to this address: a guess of the port could be another program's.
  if (!url)
    throw new Stop(`Madison started, but I cannot read the port of its web app, so I did not log in. Run \`${again(ctx, dir, 'status')}\`.`)
  return url
}

function openIt(ctx, opts, url) {
  ctx.out(`Madison is at ${url}`)
  if (!opts.open) return
  if (!openUrl(ctx, url)) ctx.out('Open that address in your browser.')
}

/**
 * The release's own setup: it makes what is missing, asks only what it must, and starts Madison. With --web (the default) it asks
 * nothing, opens the browser itself once the web app answers, and waits there when it kept the data of an earlier Madison. With
 * --terminal it asks for the Claude login in the terminal; the Zernio key waits for the browser, or for --yes.
 */
function runSetup(ctx, opts, dir, secrets) {
  const args = [
    'scripts/setup',
    opts.web ? '--web' : '--browser',
    ...(opts.yes ? ['--yes'] : []),
    ...(opts.web && opts.open ? ['--open'] : []),
    ...(opts.fresh ? ['--fresh'] : []),
  ]
  // The Zernio key never goes to setup or to compose: compose would put it in a container's environment. The key of the person's
  // own terminal for Claude is theirs to give, so it stays: setup takes it into .env, and keeps it out of compose.
  // With --yes the Claude login is only what readSecrets chose.
  // With --web setup takes none of them, so none is passed on.
  // The model provider and its key go the same way: setup writes them in .env.
  const env = withoutSecrets(
    ctx.env,
    opts.yes || opts.web ? [] : ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY'],
  )
  // An update (no `secrets`) keeps the provider that was chosen.
  if (opts.web || !secrets) delete env.MADISON_PROVIDER
  env.MADISON_LAUNCHER = 'npx'
  if (secrets?.claudeApiKey) env.ANTHROPIC_API_KEY = secrets.claudeApiKey
  if (secrets?.claudeToken) env.CLAUDE_CODE_OAUTH_TOKEN = secrets.claudeToken
  if (secrets?.provider) env.MADISON_PROVIDER = secrets.provider
  if (secrets?.openaiKey) env.OPENAI_API_KEY = secrets.openaiKey
  if (secrets?.geminiKey) env.GEMINI_API_KEY = secrets.geminiKey
  if (secrets?.company) env.MADISON_COMPANY_NAME = secrets.company
  const code = ctx.show('bash', args, { cwd: dir, env })
  if (code !== 0)
    throw new Stop(
      // Above 128: a person stopped it (Ctrl-C), and no line says why.
      `The set-up did not finish.${code > 128 ? ' Run' : ' The lines above say why. Then run'} the same command again: it goes on where it stopped.`,
      code,
    )
}

/** What an agent does in place of the browser: signs in with the Zernio key (the first valid key is the owner), and says what is left. */
async function finishAsAgent(ctx, opts, secrets, url) {
  if (!secrets.zernioKey) {
    ctx.out('No Zernio key was given: connect Zernio in the browser, or run this again with --zernio-key-file <path>.')
    return
  }
  const signed = await signIn({
    fetch: ctx.fetch,
    url,
    key: secrets.zernioKey,
    wait: ctx.wait,
    status: again(ctx, folderOf(opts, ctx), 'status'),
  })
  if (!signed.ok) throw new Stop(signed.message)
  ctx.out('Owner: logged in with your Zernio key.')
  if (secrets.company) ctx.out(`Company: ${secrets.company}`)
  const setup = await readSetup({ fetch: ctx.fetch, url, cookie: signed.cookie })
  const claude = setup?.claude?.state
  // On Codex or Gemini no Claude login is needed: setup said what that provider still needs, and the Claude values of the
  // terminal may have been left out (setup judges them).
  const other = otherRuntime(setup)
  if (other)
    ctx.out(
      `Model provider: ${other}. ${setup.model.signedIn ? 'It is logged in.' : 'It is not logged in yet: setup said what it needs.'} No Claude login is needed.`,
    )
  else if (claude === 'ok') ctx.out('Claude: logged in.')
  else if (secrets.claudeApiKey || secrets.claudeToken)
    ctx.out(
      `Claude: the login is set, and Madison has not confirmed it yet${claude ? ` (${claude})` : ''}. Run \`${again(ctx, folderOf(opts, ctx), 'status')}\` in a minute.`,
    )
  else ctx.out('Claude: not set. Give --claude-api-key-file <path> (recommended) or --claude-token-file <path>, or put the key in .env.')
  await fillBrain(ctx, opts, secrets, url, signed.cookie)
  await starterRules(ctx, opts, url, signed.cookie)
}

/** The optional Starter rules step, as the set-up page has it, on the explicit choice of --starter-rules. */
async function starterRules(ctx, opts, url, cookie) {
  if (!opts.starterRules) return
  try {
    ctx.out(await decideStarterRules({ fetch: ctx.fetch, url, cookie, choice: opts.starterRules, newId: randomUUID }))
  } catch (err) {
    throw new Stop(`${err.message} Madison runs; the set-up is done.`)
  }
}

/** The model that runs when it is not Claude ('Codex' or 'Gemini'), from /api/setup; null on Claude or when it does not say. */
function otherRuntime(setup) {
  const runtime = setup?.model?.runtime
  return runtime === 'codex' ? 'Codex' : runtime === 'gemini' ? 'Gemini' : null
}

/** The runtime's sign-in takes a moment after the start: the website run waits up to a minute for it. */
const CLAUDE_TRIES = 12
const CLAUDE_WAIT_MS = 5000

/** The optional Brain step, as the set-up page has it: a zip to import, or a website to build it from. A failure stops with its reason. */
async function fillBrain(ctx, opts, secrets, url, cookie) {
  if (!opts.brainZip && !opts.brainWebsite) return
  // Run again (as an install that stopped is), the step does not write over a brain that is filled already.
  const example = await brainIsExample({ fetch: ctx.fetch, url, cookie })
  // Asked for and not done: an exit code that is not 0, so that an agent knows. Run again, the install goes on from here.
  if (example === null) throw new Stop("Brain: its state can't be read, so it was not changed. Madison runs; run this again for the brain.")
  if (!example) {
    ctx.out('Brain: it has your company already, so it is left as it is. Change it on the Brain page.')
    return
  }
  try {
    if (opts.brainZip) {
      ctx.out(await importBrainZip({ fetch: ctx.fetch, url, cookie, path: opts.brainZip }))
      // The set-up page then goes on after its Brain step. If this is not stored, the page shows the brain as ready, one click on.
      await saveStep({ fetch: ctx.fetch, url, cookie, step: 'brain', outcome: 'done' })
    }
    if (!opts.brainWebsite) return
    // The run needs the login of the runtime that runs it: Claude's on Claude, Codex's sign-in or a Gemini key on those (every
    // runtime reads the site: Claude Code with WebFetch, Codex and Gemini with Madison's web_fetch). The provider of this run
    // counts too, while /api/setup does not say yet (the agent still starts).
    let setup = await readSetup({ fetch: ctx.fetch, url, cookie })
    // What /api/setup said last wins (.env can keep another provider than --provider; a read that fails says nothing); the run's
    // provider only while no read has said it.
    let model = setup?.model
    const runsOther = () => otherRuntime({ model: model ?? { runtime: secrets.provider } })
    const ready = () => (runsOther() ? model?.signedIn === true && model?.needed !== true : setup?.claude?.state === 'ok')
    for (let i = 0; !ready() && (runsOther() || secrets.claudeApiKey || secrets.claudeToken) && i < CLAUDE_TRIES; i++) {
      await ctx.wait(CLAUDE_WAIT_MS)
      setup = await readSetup({ fetch: ctx.fetch, url, cookie })
      model = setup?.model ?? model
    }
    if (!ready()) {
      const other = runsOther()
      const name = other === 'Codex' ? 'OpenAI (Codex)' : (other ?? 'Claude')
      ctx.out(`Brain: not built, because ${name} is not logged in yet. Build it later on the Brain page.`)
      return
    }
    ctx.out(
      await buildBrainFromWebsite({ fetch: ctx.fetch, url, cookie, website: opts.brainWebsite, brand: opts.brand ?? secrets.company }),
    )
  } catch (err) {
    throw new Stop(`${err.message} Madison runs; the set-up is done.`)
  }
}

async function install(ctx, opts) {
  const secrets = opts.yes
    ? readSecrets(opts, ctx.env)
    : {
        company: opts.company,
        zernioKey: null,
        claudeApiKey: null,
        claudeToken: null,
        // --terminal: setup takes the model provider and its key, as it takes them with --yes.
        ...(opts.terminal ? readProviderSecrets(opts, ctx.env) : {}),
      }
  const { version } = ctx.own()
  // The brain's input is checked before anything is installed: a typo does not cost a whole install.
  if (opts.brainWebsite && !(opts.brand ?? secrets.company))
    throw new Stop('--brain-website needs the brand: give --brand <name>, or --company <name>.')
  const brainInput = opts.brainWebsite
    ? (websiteProblem(opts.brainWebsite) && `--brain-website: ${websiteProblem(opts.brainWebsite)}.`) ||
      (brandProblem(opts.brand ?? secrets.company) && `The brand: ${brandProblem(opts.brand ?? secrets.company)}.`)
    : null
  if (brainInput) throw new Stop(`${brainInput} Nothing was installed.`)
  if (opts.brainZip && !isFile(opts.brainZip)) throw new Stop(`The zip of the brain cannot be read: ${opts.brainZip}`)
  needInstallTools(ctx, opts)
  const dir = folderOf(opts, ctx)
  const state = folderState(dir)
  if (state === 'other') throw new Stop(`${dir} has files that are not Madison. Use another folder with --dir.`)
  if (state === 'empty' || state === 'partial') {
    if (!opts.from && version === '0.0.0') throw new Stop('This copy of the program is not a release, so it has no release to download.')
    putRelease(await getArchive(ctx, opts, version), dir)
  } else {
    const have = installedVersion(dir)
    if (state === 'release' && have && have !== version)
      ctx.out(`This folder has Madison ${have}. Run \`${again(ctx, dir, 'update')}\` to change it to the newest release.`)
  }
  runSetup(ctx, opts, dir, secrets)
  // The web flow: setup said where Madison is, and opened the browser.
  if (opts.web) return
  const url = webAddress(ctx, dir, { strict: opts.yes })
  if (opts.yes) {
    await finishAsAgent(ctx, opts, secrets, url)
    ctx.out(`Madison is at ${url}`)
  } else openIt(ctx, opts, url)
}

function needInstalled(opts, ctx, { settings = false } = {}) {
  const dir = folderOf(opts, ctx)
  if (!['release', 'clone'].includes(folderState(dir)))
    throw new Stop(`No Madison in ${dir}. Run \`${again(ctx, dir)}\` to install it, or give the folder of yours with --dir.`)
  // Without .env, compose stops on the missing database password.
  if (settings && !has(dir, '.env')) throw new Stop(`The set-up of ${dir} did not finish. Run \`${again(ctx, dir)}\` again.`)
  return dir
}

async function update(ctx, opts) {
  needInstallTools(ctx, opts)
  const dir = needInstalled(opts, ctx)
  if (folderState(dir) !== 'release')
    throw new Stop(
      `${dir} was not made by this program, so it may be a git clone, and an update would write over your files. Update it with git: docs/user/self-hosting.md ("Update").`,
    )
  // Before the backup and the new files: a backup of such data is not one to go back to.
  dataIsWhole(dir, 'updated')
  const have = installedVersion(dir)
  const start = () => runSetup(ctx, { ...opts, yes: true, web: false, fresh: false }, dir, null)
  // `--from` (the tests) stands for the download of the newest release: it is applied as it is.
  const latest = opts.from ? 'the archive' : await latestVersion({ fetch: ctx.fetch })
  if (!opts.from && have && compare(parts(have), parts(latest)) >= 0) {
    ctx.out(`Madison ${have} is the newest release.`)
    // An update that stopped in its last step has the new files already, and only this starts them. It starts a Madison that was stopped, too, and can write the login command of the page in .env again.
    start()
    return
  }
  // Only the program of a release has the hashes of its files, and npx can keep an older program.
  const { version } = ctx.own()
  if (!opts.from && version !== '0.0.0' && compare(parts(version), parts(latest)) < 0)
    throw new Stop(
      `Madison ${latest} is there. To get it, run \`${again(ctx, dir, 'update')}\`. If you did, npm does not have it yet: try later.`,
    )
  // The archive is downloaded and its list is checked first: a backup stops Madison for a while, and a download that fails must not cost that.
  const archive = await getArchive(ctx, opts, latest)
  inspect(archive)
  // An update can change the database, and there is no way back without a backup (docs/user/self-hosting.md). The files of this folder are the old ones still.
  const backsUp = has(dir, '.env')
  if (backsUp) {
    ctx.out('Backing up first ...')
    if (ctx.show('bash', ['scripts/backup'], { cwd: dir, env: withoutSecrets(ctx.env) }) !== 0)
      throw new Stop('The backup failed, so Madison was not updated. The lines above say why.')
  }
  const now = putRelease(archive, dir)
  try {
    start()
  } catch (error) {
    // The names have the time in them, so the last one is the one of this update. Above 128: a person stopped it (Ctrl-C).
    const backup =
      backsUp &&
      has(dir, 'backups') &&
      readdirSync(join(dir, 'backups'))
        .filter((name) => /^madison-\d{4}-.*\.tar\.gz$/.test(name))
        .sort()
        .at(-1)
    if (!(error instanceof Stop) || error.code > 128 || !backup) throw error
    throw new Stop(
      `${error.message}\nIf it fails again, you can go back to ${have ? `Madison ${have}` : 'the version before'} with the backup backups/${backup}. That takes away all that happened after the backup: https://github.com/zernio-dev/madison/blob/main/docs/user/self-hosting.md#go-back`,
      error.code,
    )
  }
  ctx.out(`Madison is now ${now}. Your company folder was not changed, and the settings in .env that were there are the same.`)
  openIt(ctx, opts, webAddress(ctx, dir))
}

function compose(ctx, dir, args) {
  const code = ctx.show('docker', ['compose', ...args], { cwd: dir, env: withoutSecrets(ctx.env) })
  if (code !== 0) throw new Stop('That did not work. The lines above say why.', code)
}

/** Stops when a backup or a restore did not come to its end. As data_is_whole of scripts/setup, which has the same words. */
function dataIsWhole(dir, done) {
  const writer = join(dir, 'backups', '.running', 'container')
  if (existsSync(writer))
    throw new Stop(
      `A container of a restore that was stopped can still write, so Madison was not ${done}. Run docker rm -f ${quoted(readFileSync(writer, 'utf8').trim())}, then rm -r ${quoted(join(dir, 'backups', '.running'))}, and try again.`,
    )
  if (has(dir, join('backups', '.running')))
    throw new Stop(
      `A backup or restore runs, so Madison was not ${done}. Wait until it ends. If this computer was restarted since, none runs: then run rmdir ${quoted(join(dir, 'backups', '.running'))} and try again.`,
    )
  if (has(dir, join('backups', '.half-way')))
    throw new Stop(
      `A restore stopped half way, so Madison stays off: its data is partly old and partly new. Run scripts/restore in ${dir} again with a good backup. To delete all data instead, run scripts/setup --fresh there, in a terminal.`,
    )
}

/** All of Madison, or all but the Claude login of the page: a port that another program has must not keep Madison down. */
function startAll(ctx, dir) {
  dataIsWhole(dir, 'started')
  const up = ['up', '-d', '--wait']
  try {
    compose(ctx, dir, up)
  } catch (error) {
    // Above 128: a person stopped it (Ctrl-C).
    if (!(error instanceof Stop) || error.code > 128) throw error
    ctx.out('Madison did not start with all its parts. Now without the Claude login of the page.')
    compose(ctx, dir, [...up, '--scale', 'claude-login=0'])
  }
}

const SERVICES = ['postgres', 'scheduler', 'web', 'agent']

/** `docker compose ps` as rows, from the JSON lines (or the one array) that it prints. */
function psRows(text) {
  const t = String(text).trim()
  try {
    if (t.startsWith('[')) return JSON.parse(t)
    return t
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

/** One line for each service; exit code 0 only when all of Madison runs and is healthy, and the web app answers. */
async function status(ctx, opts, dir) {
  const ps = ctx.run('docker', ['compose', 'ps', '--all', '--format', 'json'], { cwd: dir, env: withoutSecrets(ctx.env) })
  const rows = psRows(ps.status === 0 ? ps.stdout : '')
  let healthy = true
  for (const name of SERVICES) {
    const row = rows.find((r) => r.Service === name)
    const ok = row?.State === 'running' && (!row.Health || row.Health === 'healthy')
    if (!ok) healthy = false
    ctx.out(`${name.padEnd(10)} ${row ? `${row.State}${row.Health ? ` (${row.Health})` : ''}` : 'not there'}`)
  }
  const url = webUrl(rows.find((r) => r.Service === 'web') ? JSON.stringify(rows.filter((r) => r.Service === 'web')) : '')
  let answered = false
  try {
    answered = (await ctx.fetch(url, { signal: AbortSignal.timeout(5000) })).status < 500
  } catch {
    // Not there.
  }
  if (!answered) healthy = false
  ctx.out(`web app    ${answered ? `answers at ${url}` : `does not answer at ${url}`}`)
  if (!healthy) throw new Stop('Madison is not healthy. `docker compose logs` in the folder says why.', 1)
}

/** Runs one command and returns the exit code. Prints what went wrong. */
export async function main(argv, ctx = real) {
  const opts = parseArgs(argv)
  if (opts.error) {
    ctx.err(opts.error)
    return 2
  }
  if (opts.help) {
    ctx.out(HELP)
    return 0
  }
  if (opts.version) {
    ctx.out(ctx.own().version)
    return 0
  }
  try {
    if (ctx.platform === 'win32')
      throw new Stop('Madison installs with bash. On Windows, use WSL (Windows Subsystem for Linux), and run this there.')
    if (opts.verb === 'install') await install(ctx, opts)
    else if (opts.verb === 'update') await update(ctx, opts)
    else {
      needTools(ctx, opts)
      const dir = needInstalled(opts, ctx, { settings: true })
      if (opts.verb === 'start') {
        startAll(ctx, dir)
        openIt(ctx, opts, webAddress(ctx, dir))
      } else if (opts.verb === 'stop') compose(ctx, dir, ['stop'])
      else if (opts.verb === 'claude-login') {
        // Anthropic's own sign-in, in the agent's container, by the scripts/setup of that install. It talks to the person itself, and
        // says what went wrong.
        const code = ctx.show('bash', ['scripts/setup', '--claude-login'], { cwd: dir, env: withoutSecrets(ctx.env) })
        if (code !== 0) return code
      } else if (opts.verb === 'status') await status(ctx, opts, dir)
      else if (opts.verb === 'uninstall') {
        compose(ctx, dir, ['down'])
        ctx.out(
          `Madison is stopped and its containers are gone. Your data is still there.\nTo delete it too: docker volume rm madison_postgres madison_data madison_claude-code madison_claude-agent-sdk\nThe files are in ${dir}. Delete that folder yourself when you do not need .env and company/ any more.`,
        )
      }
    }
    return 0
  } catch (error) {
    if (error instanceof Stop) {
      ctx.err(error.message)
      return error.code
    }
    if (error instanceof ArchiveError) {
      ctx.err(error.message)
      return 1
    }
    ctx.err(`Something failed: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}
