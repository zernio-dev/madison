import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SCHEMA_PATH } from './schema.ts'

export { itemsWithTag, readSchema, SCHEMA_PATH, type SchemaItem } from './schema.ts'

/** The parts of Madison that check their settings. Each tag of the schema with this name is that app's part. */
export const APPS = ['server', 'web', 'scheduler', 'compose'] as const
export type App = (typeof APPS)[number]

export type Problem = { name: string; message: string }

/** The settings of an app are wrong. The message names each variable and what is wrong with it, and never a value. */
export class ConfigError extends Error {
  readonly problems: Problem[]
  constructor(app: App, problems: Problem[]) {
    super(
      `${app}: settings are wrong. ${problems.map(({ name, message }) => `${name}: ${message}`).join('; ')}. Every setting is described in packages/config/.env.schema`,
    )
    this.name = 'ConfigError'
    this.problems = problems
  }
}

/** Varlock could not run, so nothing was checked. This is not a wrong setting. */
export class CheckUnavailable extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'CheckUnavailable'
  }
}

type VarlockOutput = {
  config?: Record<string, { value?: unknown; isSensitive?: boolean }>
  errors?: { configItems?: Record<string, unknown>; [group: string]: unknown }
}

/** A message with the value of any sensitive setting cut out. Varlock's own messages do not hold values; this is a second guard. */
function scrub(message: string, secrets: string[]): string {
  return secrets.reduce((text, secret) => text.split(secret).join('***'), message)
}

/** Varlock's command line, in the nearest node_modules above this file (a hoisted install puts it at the workspace root, the default one beside the package). */
function varlockCli(): string {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    const cli = join(dir, 'node_modules', 'varlock', 'bin', 'cli.js')
    if (existsSync(cli)) return cli
    if (dirname(dir) === dir) throw new CheckUnavailable('varlock is not installed (run pnpm install)')
  }
}

/**
 * The values that the code trims before it uses them: the two words (apps/server/src/config.ts), the runtime
 * (apps/server/src/runtime/codex-env.ts), the keys (packages/core/madison/secrets/seal.ts) and the kind of install
 * (packages/core/madison/install-mode.ts). Every other value is checked as it is: the Postgres driver, for one, cannot use a
 * DATABASE_URL with a space around it.
 */
const TRIMMED: ReadonlySet<string> = new Set([
  'MADISON_AGENT_HOST',
  'AGENT_MCP_PROXY',
  // The keys of the stored secrets: the current one, then the older one of a rotation. A comment ends each name, so that the
  // secret scan does not read the next name as the value of this one.
  'MADISON_SECRET_KEY', // current
  'MADISON_SECRET_KEY_V1', // older
  'MADISON_PROVIDER',
  'MADISON_MODE',
])

/**
 * Checks `env` against the part of the schema that `app` reads, and returns what is wrong: the variable's name and a message
 * without its value. An empty list: all is well. Other variables in `env` are not looked at. The check runs varlock in a child
 * process that gets `env` and nothing else of this process's settings, with its telemetry off. It throws `CheckUnavailable`
 * when varlock cannot run at all.
 */
export function checkConfig(app: App, env: Record<string, string | undefined> = process.env): Problem[] {
  const childEnv: Record<string, string> = { VARLOCK_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' }
  for (const name of ['PATH', 'HOME']) if (process.env[name]) childEnv[name] = process.env[name]
  for (const [name, value] of Object.entries(env)) if (value !== undefined) childEnv[name] = TRIMMED.has(name) ? value.trim() : value
  childEnv.MADISON_APP = app
  // One file, not a folder: a `.env` or `.env.local` in the folder would add settings.
  const args = [varlockCli(), 'load', '--format', 'json-full', '--compact', '--filter', `#${app}`, '--path', SCHEMA_PATH]
  let stdout: string
  let failed = false
  try {
    stdout = execFileSync(process.execPath, args, {
      env: childEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    })
  } catch (error) {
    const out = (error as { stdout?: unknown; status?: unknown }).stdout
    if (typeof out !== 'string' || (error as { status?: unknown }).status !== 1)
      throw new CheckUnavailable(`varlock did not run: ${(error as Error).message.split('\n')[0]}`)
    stdout = out
    failed = true
  }
  let output: VarlockOutput
  try {
    output = JSON.parse(stdout.slice(stdout.indexOf('{'))) as VarlockOutput
  } catch {
    throw new CheckUnavailable('varlock gave no result that can be read')
  }
  const secrets = Object.values(output.config ?? {}).flatMap((item) =>
    item.isSensitive && typeof item.value === 'string' && item.value.length >= 3 ? [item.value] : [],
  )
  const found = Object.entries(output.errors?.configItems ?? {}).map(([name, message]) => ({
    name,
    message: scrub(String(message), secrets),
  }))
  const other = Object.entries(output.errors ?? {})
    .filter(([group]) => group !== 'configItems')
    .map(([group, detail]) => ({ name: '.env.schema', message: scrub(`${group}: ${JSON.stringify(detail)}`, secrets) }))
  // Varlock refuses a sensitive value of one or two characters, because it cannot hide it in a log. That is no wrong setting.
  const named = [...found, ...other]
  // A non-zero exit that names no problem is not "all is well".
  if (failed && named.length === 0) throw new CheckUnavailable('varlock found a problem and did not name it')
  return named.filter(({ message }) => !/too short to redact/.test(message))
}

/**
 * A self-hosted install: one person on their own computer (`MADISON_AUTH=local`, which compose.yaml and the setup docs set). The
 * same rule as `installKind` of packages/core/madison/install-mode.ts, which the apps use; this package does not import core.
 */
const selfHostedInstall = (settings: Record<string, string | undefined>): boolean => settings.MADISON_AUTH === 'local'

/**
 * What an app calls first when it starts. A self-hosted install (and the `.env` of `compose`) stops with a `ConfigError` that
 * names every wrong variable. Anywhere else, such as the hosted service, whose settings are not visible from here, the same
 * names go to `warn` and the app starts: the check must never be the reason a working service does not start. When varlock
 * cannot run, `warn` says so, and the app starts in both cases.
 */
export function assertConfig(
  app: App,
  env: Record<string, string | undefined> = process.env,
  warn: (line: string) => void = console.warn,
  check: (app: App, env: Record<string, string | undefined>) => Problem[] = checkConfig,
): void {
  let problems: Problem[]
  try {
    problems = check(app, env)
  } catch (error) {
    if (error instanceof CheckUnavailable) {
      warn(`warning: the settings of ${app} were not checked: ${error.message}`)
      return
    }
    throw error
  }
  if (problems.length === 0) return
  const error = new ConfigError(app, problems)
  if (app === 'compose' || selfHostedInstall(env)) throw error
  warn(`warning: ${error.message}`)
}
