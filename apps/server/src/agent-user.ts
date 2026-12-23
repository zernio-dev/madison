// The agent's own Linux user (ZERNIO-4215). With AGENT_USER set, every claude CLI child (chats, jobs, the startup probe,
// titles) runs as that user through sudo, so its shell cannot read this service's env file, data folder or environment.
// Unset, the CLI runs as the service's user. For the strongest setup, use it with AGENT_MCP_PROXY=on: docs/user/agent-user.md.

import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import {
  AgentWorkspaces,
  IMPORT_MAX_BYTES,
  localFiles,
  oneLine,
  REMOVE_SCRIPT,
  SAFE_GIT,
  scriptFiles,
  type AgentRun,
  type AgentRunSync,
} from './agent-workspaces.ts'
import type { Overlay } from './overlay.ts'
import { defaultTranscriptsRoot, Workspaces } from './staging.ts'

const execFileAsync = promisify(execFile)

export type AgentUser = {
  /** The Linux user the CLI runs as. */
  user: string
  home: string
  /** That user's own claude CLI. */
  claudeExecutable: string
  /** PATH for the CLI and its shell: the agent's own tools only, nothing in the service's home. */
  path: string
  /** Where the MCP config files go: setgid folder of the agent's group, mode 2750, so the agent reads them and no one else. */
  runDir: string
  /**
   * `own`: the CLI uses that user's own Claude login. `service` (AGENT_CLAUDE_LOGIN=service): it gets the login variables
   * from this service's environment. Only with `shellUser`: the CLI's own user must not be the one that runs the agent's
   * commands then.
   */
  login: 'own' | 'service'
  /**
   * AGENT_SHELL_USER: the user that runs the agent's shell commands, when that is not the CLI's. The CLI starts them
   * through CLAUDE_CODE_SHELL_PREFIX (infra/docker/agent-shell). The two users share a group for the files of a workspace.
   */
  shellUser: string | null
}

const SUDO = 'sudo'
const ENV = '/usr/bin/env'
const SH = '/bin/sh'
const PKILL = '/usr/bin/pkill'
const USER_NAME = /^[a-z_][a-z0-9_-]{0,31}$/

/**
 * The agent's PATH when AGENT_PATH is unset: the agent's own bin folder and the system folders. Never the service's own
 * PATH: the agent must not run the service user's programs.
 */
const defaultAgentPath = (home: string): string => `${join(home, '.local', 'bin')}:/usr/local/bin:/usr/bin:/bin`

/**
 * The agent user settings, or null when AGENT_USER is unset (the CLI runs as the service's user).
 */
export function readAgentUser(env: NodeJS.ProcessEnv = process.env, serviceUser?: string, serviceHome = homedir()): AgentUser | null {
  const user = (env.AGENT_USER ?? '').trim()
  if (!user) return null
  if (!USER_NAME.test(user)) throw new Error(`AGENT_USER is not a valid user name: ${user}`)
  if (user === 'root' || user === (serviceUser ?? userInfo().username))
    throw new Error(`AGENT_USER must be a separate, unprivileged user, not ${user}`)
  const home = env.AGENT_HOME || `/home/${user}`
  const shellUser = (env.AGENT_SHELL_USER ?? '').trim() || null
  if (shellUser && (!USER_NAME.test(shellUser) || ['root', user, serviceUser ?? userInfo().username].includes(shellUser)))
    throw new Error(`AGENT_SHELL_USER must be a third, unprivileged user, not ${shellUser}`)
  const login = (env.AGENT_CLAUDE_LOGIN ?? '').trim() || 'own'
  if (login !== 'own' && login !== 'service') throw new Error(`AGENT_CLAUDE_LOGIN must be own or service, not ${JSON.stringify(login)}`)
  if (login === 'service' && !shellUser)
    throw new Error("AGENT_CLAUDE_LOGIN=service needs AGENT_SHELL_USER: without it the agent's shell runs as the user that gets the login")
  return {
    user,
    home,
    claudeExecutable: env.AGENT_CLAUDE_EXECUTABLE || join(home, '.local', 'bin', 'claude'),
    path: env.AGENT_PATH || defaultAgentPath(home),
    runDir: env.AGENT_RUN_DIR || join(serviceHome, '.local', 'share', 'madison-agent-run'),
    login,
    shellUser,
  }
}

/** Variables the CLI needs: its own switches (CLAUDE_*, ENABLE_*, DISABLE_*) and the locale. */
const PASSED = /^(?:CLAUDE_|ENABLE_|DISABLE_|LC_)|^(?:LANG|LANGUAGE|TZ|NODE_ENV)$/
/** A name that may hold a secret never passes, whatever its prefix. */
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE/i
/** Points at the service user's Claude folder; the agent has its own. */
const DROPPED = new Set(['CLAUDE_CONFIG_DIR'])

/**
 * The CLI's whole environment as the agent user: an allowlist of what the SDK hands over, and the agent's own HOME, USER,
 * SHELL and PATH. No service secret, no MCP_* token and no Anthropic key: the CLI logs in with the agent user's own login.
 */
export function agentEnv(env: Record<string, string | undefined>, agent: AgentUser): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !PASSED.test(key) || SECRET_NAME.test(key) || DROPPED.has(key)) continue
    out[key] = value
  }
  return { ...out, HOME: agent.home, USER: agent.user, LOGNAME: agent.user, SHELL: '/bin/bash', PATH: agent.path }
}

/** The variables that are a Claude login, or say where it is used (docs/user/claude-login.md). */
const LOGIN_NAME = /^(?:ANTHROPIC_|AWS_|CLAUDE_CODE_OAUTH_)|^(?:GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_PROJECT|CLOUD_ML_REGION)$/

/**
 * With `login: 'service'`, the login variables of `env`, for the environment of sudo, which hands the named ones on. Only
 * their names go into the arguments. Nothing here looks at a value.
 */
function loginEnv(env: Record<string, string | undefined>, agent: AgentUser): Record<string, string> {
  if (agent.login !== 'service') return {}
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && LOGIN_NAME.test(entry[0])),
  )
}

/**
 * The SDK passes the MCP config, tokens included, as `--mcp-config <json>`. Arguments are not private, so the JSON goes into
 * a file that only the agent user and the service can read, and the argument names the file. Keep it so. Returns the new arguments and the JSON, or null when there is no
 * inline config.
 */
export function splitMcpConfig(args: readonly string[], file: string): { args: string[]; json: string } | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--mcp-config' && i + 1 < args.length && args[i + 1]!.trimStart().startsWith('{')) {
      return { args: [...args.slice(0, i + 1), file, ...args.slice(i + 2)], json: args[i + 1]! }
    }
    if (arg.startsWith('--mcp-config=') && arg.slice('--mcp-config='.length).trimStart().startsWith('{')) {
      return { args: [...args.slice(0, i), `--mcp-config=${file}`, ...args.slice(i + 1)], json: arg.slice('--mcp-config='.length) }
    }
  }
  return null
}

/** As the agent, enter the CLI's cwd and run it: the service itself never enters the agent's workspace (agent-workspaces.ts). */
const CD_SCRIPT = 'cd -- "$1" && shift && exec "$@"'

/**
 * `sudo -n -u <agent> -- /usr/bin/env -i K=V… [/bin/sh -c 'cd …' sh <cwd>] <command> <args>`: sudo keeps none of the
 * service's environment, and the cwd is entered as the agent. `keep`: names that sudo hands on from its own environment
 * (loginEnv). `env -i` would take them away again, so then sudo's own clean environment is the base.
 */
function sudoArgs(
  agent: AgentUser,
  command: string,
  args: readonly string[],
  env: Record<string, string>,
  cwd?: string,
  keep: readonly string[] = [],
): string[] {
  const enter = cwd ? [SH, '-c', CD_SCRIPT, 'sh', cwd] : []
  return [
    '-n',
    '-u',
    agent.user,
    ...(keep.length > 0 ? [`--preserve-env=${keep.join(',')}`, '--', ENV] : ['--', ENV, '-i']),
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
    ...enter,
    command,
    ...args,
  ]
}

export type Spawn = (
  command: string,
  args: string[],
  opts: { cwd?: string; env: Record<string, string>; signal: AbortSignal },
) => ChildProcess

const defaultSpawn: Spawn = (command, args, opts) => spawn(command, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] })

/** sudo itself needs no more than this; it sets the command's environment from `env -i`. */
const SUDO_ENV = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }

/**
 * The SDK's `spawnClaudeCodeProcess` for the agent user. The MCP config goes into a file in `runDir` (mode 640, the
 * folder's group), which is deleted when the CLI exits. The CLI's stderr goes to `onStderr`, line by line.
 */
export function agentSpawner(
  agent: AgentUser,
  onStderr: (line: string) => void,
  run: Spawn = defaultSpawn,
  beforeSpawn: () => void = () => {},
): (opts: SpawnOptions) => SpawnedProcess {
  return (opts) => {
    beforeSpawn()
    const file = join(agent.runDir, `mcp-${randomBytes(12).toString('hex')}.json`)
    const split = splitMcpConfig(opts.args, file)
    if (split) {
      writeFileSync(file, split.json, { mode: 0o640, flag: 'wx' })
      // The mode given to open() loses what the umask takes away; the agent's group must still read it.
      chmodSync(file, 0o640)
    }
    const cleanup = () => {
      if (split) rmSync(file, { force: true })
    }
    let child: ChildProcess
    try {
      const login = loginEnv(opts.env, agent)
      child = run(SUDO, sudoArgs(agent, opts.command, split?.args ?? opts.args, agentEnv(opts.env, agent), opts.cwd, Object.keys(login)), {
        cwd: '/',
        env: { ...login, ...SUDO_ENV },
        signal: opts.signal,
      })
    } catch (err) {
      cleanup()
      throw err
    }
    child.once('exit', cleanup)
    child.once('error', cleanup)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (data: string) => {
      for (const line of data.split('\n')) if (line.trim()) onStderr(line)
    })
    return child as SpawnedProcess
  }
}

/** Deletes MCP config files a crashed run left behind. */
export function clearRunDir(agent: AgentUser): void {
  let names: string[] = []
  try {
    names = readdirSync(agent.runDir)
  } catch {
    return
  }
  for (const name of names) if (/^mcp-[0-9a-f]+\.json$/.test(name)) rmSync(join(agent.runDir, name), { force: true })
}

export type Exec = (command: string, args: string[], env?: Record<string, string>) => Promise<{ stdout: string }>

const defaultExec: Exec = (command, args, env = {}) =>
  execFileAsync(command, args, { encoding: 'utf8', timeout: 120_000, env: { ...env, ...SUDO_ENV }, maxBuffer: 1024 * 1024 })

export type AgentCheckPaths = {
  /** Must NOT be readable by the agent. */
  closed: string[]
  /** Folders the agent must own and write: the root of its workspaces (agent-workspaces.ts), which the service never enters. */
  own: string[]
  /**
   * The jobs' folder (jobsDirOf), with each `job-*` in it: the agent's own, no link, nothing open to its group or others,
   * and the folder above it closed to writes of others (else the shell user could rename it and put its own in its place).
   * Else a chat's shell could reach a job's files (ZERNIO-4992). None without a shell user.
   */
  private?: string[]
  /** Must be readable (files). */
  readable: string[]
  /** The agent's claude CLI: must run. */
  executable: string
  /** Live checkout: git must work there as the agent (safe.directory), and it must hold no readable secret-looking file. Empty: not checked, the agent cannot reach it. */
  checkout: string
  /** Where the CLI runs, when that is not `checkout` (an overlay's merged folder): the login check reads the project settings there. */
  cwd?: string
}

/**
 * The startup check, run as the agent user. It only tests access (`test`, opening a file without reading it); it never
 * prints a file's contents. Each failure is one line on stdout. The login may be any that Claude Code accepts
 * (docs/user/claude-login.md); the CLI is asked the way chats start it, see `AUTH_STATUS_ARGS`.
 */
export const CHECK_SCRIPT = `
[ -x /usr/bin/python3 ] || echo "/usr/bin/python3 is missing: the service writes the folders of the chats with it (install python3)"
n_closed=$1; shift
i=0
while [ "$i" -lt "$n_closed" ]; do
  p=$1; shift; i=$((i + 1))
  if [ -d "$p" ]; then
    if [ -r "$p" ] || [ -x "$p" ]; then echo "readable: $p"; fi
  elif [ -r "$p" ] || ( : < "$p" ) 2>/dev/null; then echo "readable: $p"; fi
done
n_own=$1; shift
i=0
while [ "$i" -lt "$n_own" ]; do
  p=$1; shift; i=$((i + 1))
  if ! [ -d "$p" ] || [ -L "$p" ] || ! [ -O "$p" ] || ! [ -w "$p" ] || ! [ -x "$p" ]; then echo "not a folder the agent owns and writes: $p"; fi
done
n_private=$1; shift
i=0
while [ "$i" -lt "$n_private" ]; do
  p=$1; shift; i=$((i + 1))
  me=$(id -un)
  up=$(dirname -- "$p")
  if [ $((0$(stat -c %a -- "$up") & 18)) -ne 0 ]; then echo "the folder above the job folders lets others write: $up (run: sudo -u $me chmod go-w $up)"; fi
  if ! [ -e "$p" ] && ! [ -L "$p" ]; then echo "job folder missing: $p (make it: sudo -u $me mkdir -m 700 $p)"; continue; fi
  for f in "$p" "$p"/job-*; do
    if ! [ -e "$f" ] && ! [ -L "$f" ]; then continue; fi
    if [ -L "$f" ]; then echo "job folder is a link: $f (remove the link: sudo -u $me rm $f)"
    elif ! [ -d "$f" ] || ! [ -O "$f" ]; then echo "job folder is not a folder of $me: $f (remove it as its owner or as root; the service makes it again)"
    elif [ $((0$(stat -c %a -- "$f") & 63)) -ne 0 ] || ! [ -w "$f" ] || ! [ -x "$f" ]; then echo "job folder is open to others or closed to $me: $f (run: sudo -u $me chmod 700 $f)"
    fi
  done
done
n_readable=$1; shift
i=0
while [ "$i" -lt "$n_readable" ]; do
  p=$1; shift; i=$((i + 1))
  if ! [ -r "$p" ]; then echo "not readable: $p"; fi
done
exe=$1; checkout=$2; cwd=\${3:-$2}
if ! [ -x "$exe" ]; then
  echo "not executable: $exe"
elif ! (cd "$cwd" 2>/dev/null; "$exe" --setting-sources project auth status --json 2>/dev/null) | grep -q '"loggedIn": *true'; then
  echo "$exe has no Claude login of its own (run: sudo -u $(id -un) -i claude, then /login; docs/user/claude-login.md)"
fi
[ -n "$checkout" ] || exit 0
git -C "$checkout" rev-parse --git-dir >/dev/null 2>&1 || echo "git does not work in $checkout (safe.directory?)"
# Tracked files are reviewed repo content, not secrets left on the computer.
find "$checkout" \\( -name node_modules -o -name .git \\) -prune -o -type f \\( -name '.env*' -o -name '*.pem' -o -iname '*credentials*' \\) -readable -print 2>/dev/null |
  while IFS= read -r f; do
    git -C "$checkout" ls-files --error-unmatch -- "$f" >/dev/null 2>&1 || echo "secret-looking file readable: $f"
  done | head -n 5
exit 0
`

/** `env` is what the service gives the CLI: the check gets the part that chats get, so a cloud switch counts in both. */
export function checkArgs(agent: AgentUser, paths: AgentCheckPaths, env: Record<string, string | undefined>): string[] {
  return [
    ...sudoArgs(agent, SH, ['-c', CHECK_SCRIPT, 'agent-check'], agentEnv(env, agent), undefined, Object.keys(loginEnv(env, agent))),
    String(paths.closed.length),
    ...paths.closed,
    String(paths.own.length),
    ...paths.own,
    String(paths.private?.length ?? 0),
    ...(paths.private ?? []),
    String(paths.readable.length),
    ...paths.readable,
    paths.executable,
    paths.checkout,
    ...(paths.cwd ? [paths.cwd] : []),
  ]
}

/**
 * Checks the setup of this computer as the agent user. Returns the problems found, empty when the setup is complete. A sudo that
 * refuses (no rule yet) is one problem too. Writes a probe file in `runDir` first, to see that the agent can read it.
 */
export async function checkAgentUser(
  agent: AgentUser,
  paths: AgentCheckPaths,
  env: Record<string, string | undefined>,
  exec: Exec = defaultExec,
): Promise<string[]> {
  const probe = join(agent.runDir, `mcp-${randomBytes(12).toString('hex')}.json`)
  const problems: string[] = []
  try {
    writeFileSync(probe, '{}', { mode: 0o640, flag: 'wx' })
    chmodSync(probe, 0o640)
  } catch (err) {
    problems.push(`cannot write in ${agent.runDir}: ${(err as Error).message}`)
  }
  try {
    const readable = problems.length === 0 ? [...paths.readable, probe] : paths.readable
    const { stdout } = await exec(SUDO, checkArgs(agent, { ...paths, readable }, env), loginEnv(env, agent))
    const lines = stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    // The service's own login can be missing: it then stays up, and the web app shows how to sign in (login.ts).
    problems.push(...lines.filter((l) => !(agent.login === 'service' && l.includes('has no Claude login'))))
  } catch (err) {
    const e = err as Error & { stderr?: string }
    problems.push(`sudo -u ${agent.user} failed: ${(e.stderr || e.message).trim().split('\n')[0]}`)
  } finally {
    rmSync(probe, { force: true })
  }
  return problems
}

/**
 * Asks the CLI if it has a credential, with the settings chats and jobs load (`settingSources: ['project']`, agent.ts).
 * Without the flag, a key in the user's own ~/.claude/settings.json would count here, and then every chat would fail.
 */
const AUTH_STATUS_ARGS = ['--setting-sources', 'project', 'auth', 'status', '--json']

/** `plan`: the subscription, when the CLI names one. */
export type ClaudeLogin = { state: 'in'; method: string; plan?: string } | { state: 'out' } | { state: 'unknown'; reason: string }

type StatusExec = (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>

const statusExec: StatusExec = (command, args, opts) =>
  execFileAsync(command, args, { ...opts, encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 })

/** Asks the agent user's own CLI (AGENT_USER), through sudo as its chats run. */
export const agentStatusExec =
  (agent: AgentUser, exec: typeof execFileAsync = execFileAsync): StatusExec =>
  (command, args, { cwd, env }) =>
    exec(SUDO, sudoArgs(agent, command, args, agentEnv(env, agent), cwd, Object.keys(loginEnv(env, agent))), {
      cwd: '/',
      env: { ...loginEnv(env, agent), ...SUDO_ENV },
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    })

/**
 * The login of a CLI that runs as this service's user (no AGENT_USER): any credential Claude Code accepts. `env` is what
 * the CLI gets (`childEnv()`). Only the CLI's own "not logged in" is `out`; a CLI that does not answer is `unknown`.
 * It reads the CLI's status only, never a token or a credential file.
 */
export async function claudeLogin(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  exec: StatusExec = statusExec,
): Promise<ClaudeLogin> {
  let stdout: string
  let failure = 'no readable status'
  try {
    stdout = (await exec(executable, AUTH_STATUS_ARGS, { cwd, env })).stdout
  } catch (err) {
    // Not logged in is exit code 1, with the same JSON on stdout.
    const e = err as Error & { stdout?: string }
    stdout = e.stdout ?? ''
    failure = e.message.split('\n')[0]!
  }
  try {
    const status = JSON.parse(stdout) as {
      loggedIn?: unknown
      authMethod?: unknown
      apiProvider?: unknown
      subscriptionType?: unknown
    } | null
    if (status?.loggedIn === false) return { state: 'out' }
    if (status?.loggedIn === true) {
      const method = String((status.authMethod === 'third_party' && status.apiProvider) || status.authMethod || 'unknown method')
      const plan =
        typeof status.subscriptionType === 'string' && /^[a-z][a-z0-9_ -]{0,30}$/i.test(status.subscriptionType)
          ? status.subscriptionType
          : undefined
      return { state: 'in', method, ...(plan ? { plan } : {}) }
    }
  } catch {
    // Not JSON: unknown, below.
  }
  return { state: 'unknown', reason: failure }
}

/**
 * The version of Claude Code (`claude --version`, which prints "2.1.346 (Claude Code)"), or null when it does not run or prints
 * no version. Only the version number goes on: the web app's first page shows it.
 */
export async function claudeVersion(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  exec: StatusExec = statusExec,
): Promise<string | null> {
  try {
    const { stdout } = await exec(executable, ['--version'], { cwd, env })
    return /^\s*(\d+\.\d+\.\d+)\b/.exec(stdout)?.[1] ?? null
  } catch {
    return null
  }
}

/**
 * How the SDK starts the CLI: as the agent user through sudo when AGENT_USER is set, else directly as before. Spread into
 * every query()'s options (chats, jobs, the startup probe, titles).
 */
export function cliLaunch(
  cfg: LaunchConfig,
  onStderr: (line: string) => void,
  log: (msg: string) => void = onStderr,
): { pathToClaudeCodeExecutable: string; spawnClaudeCodeProcess?: (opts: SpawnOptions) => SpawnedProcess } {
  const agent = cfg.agentUser
  if (!agent) return { pathToClaudeCodeExecutable: cfg.claudeExecutable }
  return {
    pathToClaudeCodeExecutable: agent.claudeExecutable,
    spawnClaudeCodeProcess: agentSpawner(agent, onStderr, defaultSpawn, () => guardHome(cfg, agent, log)),
  }
}

type LaunchConfig = {
  claudeExecutable: string
  agentUser: AgentUser | null
  agentCwd?: string
  worktreesDir?: string
  codeRepoDir?: string
  overlay?: Overlay | null
}

/** The folders that the agent works in: the live checkout (with an overlay: its merged folder and the company folder), the worktrees and the code mirror. */
export const workFoldersOf = (cfg: Pick<LaunchConfig, 'agentCwd' | 'overlay' | 'worktreesDir' | 'codeRepoDir'>): string[] =>
  [cfg.agentCwd, cfg.overlay?.companyDir, cfg.worktreesDir, cfg.codeRepoDir].filter((p): p is string => typeof p === 'string' && p !== '')

/** What the agent needs inside the service user's home: its folders and the run folder. */
const agentNeeds = (cfg: LaunchConfig, agent: AgentUser): string[] => [...workFoldersOf(cfg), agent.runDir].filter(Boolean)

/** closeOpenEntries() before a CLI starts, with a log line for anything it closed or could not close. */
export function guardHome(cfg: LaunchConfig, agent: AgentUser, log: (msg: string) => void, serviceHome = homedir()): string[] {
  const { closed, failed } = closeOpenEntries(serviceHome, agentNeeds(cfg, agent))
  if (closed.length > 0) log(`agent user: removed "other" access from ${closed.join(', ')}`)
  if (failed.length > 0) log(`agent user: could not remove "other" access from ${failed.join(', ')}`)
  return failed
}

/** The sudo arguments that run a /bin/sh script as the agent, with a minimal environment (system PATH: the agent's own bin is not on it). */
export const scriptArgs = (agent: AgentUser, script: string, args: readonly string[]): string[] => [
  '-n',
  '-u',
  agent.user,
  '--',
  ENV,
  '-i',
  `HOME=${agent.home}`,
  'PATH=/usr/bin:/bin',
  'LANG=C.UTF-8',
  SH,
  '-c',
  script,
  'sh',
  ...args,
]

/**
 * sudo's arguments for a script as the shell user (AGENT_SHELL_USER), with a clean env and the system PATH: as the agent's
 * own commands run, so a script can do nothing they cannot.
 */
export const shellScriptArgs = (agent: AgentUser, script: string, args: readonly string[]): string[] => [
  '-n',
  '-u',
  agent.shellUser!,
  '--',
  ENV,
  '-i',
  'PATH=/usr/bin:/bin',
  'LANG=C.UTF-8',
  SH,
  '-c',
  script,
  'sh',
  ...args,
]

/** A handoff from the agent is at most IMPORT_MAX_BYTES (agent-workspaces.ts); a little room for tar's own blocks. */
const HANDOFF_MAX = IMPORT_MAX_BYTES + 1024 * 1024

/**
 * As the shell user, before a script of the CLI's user works in the workspace: what the agent's commands made there is
 * opened to the group that the two share. Best effort: what stays closed makes the script itself fail, with the reason.
 */
const SHARE_SCRIPT = 'find "$1" -user "$(id -un)" ! -type l -exec chmod g+rwX {} + 2>/dev/null; exit 0'

/**
 * In front of a script that writes: what it makes is closed to the shell user until OPEN_SCRIPT, and so is the top folder.
 * Else a command, also one of another chat, could put a `.claude` of its own there while the files are replaced.
 */
const CLOSED_FIRST = 'umask 022; if [ -d "$1" ]; then chmod 0755 -- "$1" || exit 1; fi\n'

/**
 * After it: the agent's commands may change what is theirs to edit, and nothing else. The sticky bit keeps the other files
 * and folders at the top in place, above all `.claude`: its settings file could name a program that Claude Code starts
 * with its login. That folder and file are closed to their owner too, so the CLI's own tools cannot replace them either.
 * It works on open files and follows no link: the agent's commands can swap a folder for a link at any time. A file with a
 * second name is left alone, because the other name can be outside.
 */
export const OPEN_SCRIPT = `[ -d "$1" ] || exit 0
exec /usr/bin/python3 -I -c '
import os, stat, sys
me = os.geteuid()
FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
def share(name, at):
    try:
        if not stat.S_IFMT(os.stat(name, dir_fd=at, follow_symlinks=False).st_mode) in (stat.S_IFREG, stat.S_IFDIR): return
        fd = os.open(name, FLAGS, dir_fd=at)
    except (FileNotFoundError, PermissionError, OSError):
        return
    try:
        st = os.fstat(fd)
        mode = stat.S_IMODE(st.st_mode)
        if stat.S_ISDIR(st.st_mode):
            if st.st_uid == me: os.fchmod(fd, mode | 0o070)
            for child in os.listdir(fd): share(child, fd)
        elif stat.S_ISREG(st.st_mode) and st.st_uid == me and st.st_nlink == 1:
            os.fchmod(fd, mode | 0o060 | (0o010 if mode & 0o100 else 0))
    finally:
        os.close(fd)
top = os.open(sys.argv[1], FLAGS | os.O_DIRECTORY)
try: os.mkdir(".claude", 0o755, dir_fd=top)
except FileExistsError: pass
closed = os.open(".claude", FLAGS | os.O_DIRECTORY, dir_fd=top)
if os.fstat(closed).st_uid != me: sys.exit(".claude is not of " + str(me))
for name in os.listdir(closed):
    if name != "skills" and stat.S_ISREG(os.stat(name, dir_fd=closed, follow_symlinks=False).st_mode):
        fd = os.open(name, FLAGS, dir_fd=closed)
        os.fchmod(fd, 0o444)
        os.close(fd)
share("skills", closed)
os.fchmod(closed, 0o555)
for name in ("CLAUDE.md", "knowledge", "assets"): share(name, top)
os.fchmod(top, 0o3775)
' "$1"`

/**
 * A script that writes, with the top folder closed to the shell user around it (CLOSED_FIRST, OPEN_SCRIPT). It is opened
 * again also when the script fails: a top folder left closed stops the agent's commands and the shell user's file tools
 * from making anything there. The script's own error wins over one of the opening.
 */
export async function closedWrite(run: AgentRun, script: string, args: string[], input: Buffer): Promise<Buffer> {
  let out: Buffer
  try {
    out = await run(CLOSED_FIRST + script, args, input)
  } catch (err) {
    await run(OPEN_SCRIPT, [args[0]!]).catch(() => {})
    throw err
  }
  await run(OPEN_SCRIPT, [args[0]!])
  return out
}

/** The runners for a workspace that the CLI's user and the shell user share: both scripts above around each script. */
function sharedRunners(agent: AgentUser, plain: { run: AgentRun; runSync: AgentRunSync }): { run: AgentRun; runSync: AgentRunSync } {
  const before = (dir: string) => ['-n', '-u', agent.shellUser!, '--', ENV, '-i', 'PATH=/usr/bin:/bin', SH, '-c', SHARE_SCRIPT, 'sh', dir]
  const opts = { cwd: '/', env: SUDO_ENV, timeout: 30_000 }
  return {
    run: async (script, args, input) => {
      await execFileAsync(SUDO, before(args[0]!), opts)
      return input ? closedWrite(plain.run, script, args, input) : plain.run(script, args)
    },
    runSync: (script, args, input) => {
      execFileSync(SUDO, before(args[0]!), { ...opts, stdio: 'ignore' })
      let out: Buffer
      try {
        out = plain.runSync(CLOSED_FIRST + script, args, input)
      } catch (err) {
        try {
          plain.runSync(OPEN_SCRIPT, [args[0]!])
        } catch {}
        throw err
      }
      plain.runSync(OPEN_SCRIPT, [args[0]!])
      return out
    },
  }
}

/** Runs scripts as the agent (agent-workspaces.ts): stdin in, stdout out, stderr in the error. The first argument of a script is the workspace. */
function agentRunners(agent: AgentUser): { run: AgentRun; runSync: AgentRunSync } {
  const plain = plainRunners(agent)
  return agent.shellUser ? sharedRunners(agent, plain) : plain
}

/**
 * The scripts runner for another agent's file tools (harness-tools.ts): the agent user's, or the shell user's when it shares
 * the workspaces (AGENT_SHELL_USER). The shell user's commands can put a link there between a check and a use, and the
 * agent user would follow it to what only it may read or write; the shell user reaches nothing its commands do not.
 */
export function agentRun(agent: AgentUser): AgentRun {
  return agent.shellUser ? runnersOf((script, args) => shellScriptArgs(agent, script, args)).run : plainRunners(agent).run
}

/**
 * The runners of the file tools (harness-tools.ts) in `dir`, and the user they run as. A job's workspace in the jobs'
 * folder (`jobsDir`) is reached as the agent user (jobRunners): the shell user cannot enter it, so no other user can put
 * a link there. Elsewhere as agentRun and agentTopRun: a Codex chat's tools so run as the shell user, which the jobs'
 * folder keeps out.
 */
export function brainRuns(agent: AgentUser, dir: string, jobsDir: string | null): { run: AgentRun; topRun: AgentRun; user: string } {
  if (jobsDir && dirname(dir) === jobsDir) {
    const { run } = jobRunners(agent)
    return { run, topRun: run, user: agent.user }
  }
  return { run: agentRun(agent), topRun: agentTopRun(agent), user: agent.shellUser ?? agent.user }
}

/**
 * The runner for a write of a file at the top of a workspace (harness-tools.ts scriptBrainFiles): the agent user's, as the
 * workspace scripts run, because the top folder is its own and sticky. No folder is on the way to swap for a link, the
 * rename replaces a link at the end without following it, and the temporary file is new (mktemp).
 */
function agentTopRun(agent: AgentUser): AgentRun {
  return agentRunners(agent).run
}

function plainRunners(agent: AgentUser): { run: AgentRun; runSync: AgentRunSync } {
  return runnersOf((script, args) => scriptArgs(agent, script, args))
}

/** Runs each script with sudo and the arguments `argsOf` gives. */
function runnersOf(argsOf: (script: string, args: readonly string[]) => string[]): { run: AgentRun; runSync: AgentRunSync } {
  const opts = (input?: Buffer) => ({ env: SUDO_ENV, cwd: '/', maxBuffer: HANDOFF_MAX, timeout: 120_000, ...(input ? { input } : {}) })
  return {
    run: (script, args, input) =>
      new Promise((resolve, reject) => {
        const child = execFile(SUDO, argsOf(script, args), { ...opts(), encoding: 'buffer' }, (err, stdout, stderr) => {
          if (err)
            reject(
              Object.assign(err, {
                message: `agent script failed (${err.code ?? err.signal ?? 'error'}): ${oneLine(stderr.toString(), 300)}`,
              }),
            )
          else resolve(stdout)
        })
        // A script that exits without reading stdin closes the pipe: its exit status is the error, not EPIPE.
        child.stdin?.on('error', () => {})
        child.stdin?.end(input)
      }),
    // ensure() runs on the event loop: a short limit, so a hung agent script cannot stall the service for long.
    runSync: (script, args, input) =>
      execFileSync(SUDO, argsOf(script, args), { ...opts(input), timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] }),
  }
}

/**
 * The workspaces with an agent user or an overlay (overlay.ts): the agent's copies under `worktreesDir`, the service's own
 * git worktrees in its data folder.
 */
export function agentWorkspaces(
  cfg: { agentCwd: string; worktreesDir: string; dataDir: string; overlay?: Overlay | null },
  agent: AgentUser | null,
  log: (msg: string) => void,
): AgentWorkspaces {
  const scripts = agent && agentRunners(agent)
  const jobs = jobsDirOf({ ...cfg, agentUser: agent })
  const job = agent && jobs ? jobRunners(agent) : null
  return new AgentWorkspaces({
    root: cfg.worktreesDir,
    ...(jobs && job ? { jobs: { root: jobs, files: scriptFiles(job.run, job.runSync) } } : {}),
    private: new Workspaces(cfg.overlay?.companyDir ?? cfg.agentCwd, privateWorktreesDir(cfg.dataDir), {
      log,
      gitConfig: SAFE_GIT,
      overlay: cfg.overlay,
    }),
    overlay: cfg.overlay,
    stateDir: join(cfg.dataDir, 'agent-base'),
    files: scripts ? scriptFiles(scripts.run, scripts.runSync) : localFiles(),
    transcriptsRoot: agent ? join(agent.home, '.claude', 'projects') : defaultTranscriptsRoot(),
    ...(agent ? { oldTranscriptsRoot: defaultTranscriptsRoot() } : {}),
    log,
  })
}

/** The service's own git worktrees with an agent user: inside its data folder, which the agent cannot reach. */
const privateWorktreesDir = (dataDir: string): string => join(dataDir, 'worktrees')

/**
 * Where the jobs' workspaces are (ZERNIO-4992): with a shell user, `<WORKTREES_DIR>/.jobs`, a folder of the agent user with
 * mode 0700, and each `job-<id>` in it the same. The shell user, which runs every chat's commands, cannot list, read or
 * write there itself. A chat can still reach it through its file tools or the sync scripts, which run as the owner (see
 * "What stays open" in docs/user/agent-user.md). Null without a shell user: the shell then runs as the agent
 * user, the owner, so such a folder would close nothing, and the jobs stay next to the chats (docs/user/agent-user.md).
 */
export function jobsDirOf(cfg: { worktreesDir: string; agentUser: AgentUser | null }): string | null {
  return cfg.agentUser?.shellUser ? join(cfg.worktreesDir, '.jobs') : null
}

/**
 * The runners for a job's workspace: as the agent user only, with nothing open to its group or others (umask 077). Not the
 * shared ones of the chats: no script of the shell user, and no folder opened to the group that the two users share.
 */
function jobRunners(agent: AgentUser): { run: AgentRun; runSync: AgentRunSync } {
  const plain = plainRunners(agent)
  return {
    run: (script, args, input) => plain.run(jobScript(script), args, input),
    runSync: (script, args, input) => plain.runSync(jobScript(script), args, input),
  }
}

/** A script for a job's workspace: what it makes is the agent user's alone. */
export const jobScript = (script: string): string => `umask 077\n${script}`

/** The folder of the jobs, made as the agent user, closed. One that is there stays as it is: the start check judges it. */
const JOBS_DIR_SCRIPT = 'umask 077; [ -e "$1" ] || [ -L "$1" ] || mkdir -- "$1"'

/** Makes the jobs' folder (jobsDirOf) before the start check, which then tests its owner and mode. */
export async function makeJobsDir(agent: AgentUser, dir: string, run: AgentRun = plainRunners(agent).run): Promise<void> {
  await run(JOBS_DIR_SCRIPT, [dir])
}

/** A job's workspace from before ZERNIO-4992, directly in WORKTREES_DIR: `job-` and a job id (schema.ts ID), nothing else. */
const OLD_JOB_FOLDER = /^job-[0-9a-f]{24}$/

/** As the agent user: the names of the folders directly in `$1` that start with `job-`. `-type d` is never a link. */
const OLD_JOBS_SCRIPT = `find "$1" -mindepth 1 -maxdepth 1 -type d -name 'job-*' -print0`

/**
 * With the jobs' folder in use, removes the jobs' workspaces that are still at the old place, next to the chats: those of
 * jobs that ran when the service stopped. Only a folder (never a link) whose name is exactly `job-<id>`; a chat's folder has
 * no such name. `list` runs as the agent user; `remove` is the removal of a chat's workspace, which opens the shell user's
 * files to the group first. Returns the names removed.
 */
export async function removeOldJobFolders(
  agent: AgentUser,
  worktreesDir: string,
  list: AgentRun = plainRunners(agent).run,
  remove: AgentRun = agentRunners(agent).run,
): Promise<string[]> {
  const names = (await list(OLD_JOBS_SCRIPT, [worktreesDir]))
    .toString('utf8')
    .split('\0')
    .map((path) => path.slice(path.lastIndexOf('/') + 1))
    .filter((name) => OLD_JOB_FOLDER.test(name))
  for (const name of names) await remove(REMOVE_SCRIPT, [join(worktreesDir, name)])
  return names
}

/**
 * What the startup check tests. Closed: the service's env file and its folder, a folder `secrets` in its home, its data folder,
 * the service user's Claude folder and ~/.config, and this process's environment. Open: the workspaces root (the agent's own),
 * the live checkout's CLAUDE.md and settings, the agent's claude.
 */
export function agentCheckPaths(
  cfg: {
    agentUser: AgentUser
    agentCwd: string
    worktreesDir: string
    dataDir: string
    codeRepoUrl?: string
    codeRepoDir?: string
    overlay?: Overlay | null
  },
  envFile: string,
  serviceHome = homedir(),
  pid = process.pid,
): AgentCheckPaths {
  // With a shell user (the container image), only the service can enter the company folder: the chats work on copies.
  const companyClosed = Boolean(cfg.agentUser.shellUser && cfg.overlay?.split)
  return {
    closed: [
      envFile,
      dirname(envFile),
      join(serviceHome, 'secrets'),
      cfg.dataDir,
      join(serviceHome, '.claude'),
      join(serviceHome, '.config'),
      `/proc/${pid}/environ`,
      ...(companyClosed ? [cfg.overlay!.companyDir] : []),
    ],
    own: [cfg.worktreesDir],
    private: jobsDirOf(cfg) ? [jobsDirOf(cfg)!] : [],
    readable: [
      join(cfg.agentCwd, 'CLAUDE.md'),
      join(cfg.agentCwd, '.claude', 'settings.json'),
      // The code mirror, once cloned (a first start clones it later).
      ...(cfg.codeRepoUrl && cfg.codeRepoDir && existsSync(join(cfg.codeRepoDir, '.git')) ? [join(cfg.codeRepoDir, '.git', 'HEAD')] : []),
    ],
    executable: cfg.agentUser.claudeExecutable,
    // The merged folder of an overlay has no git; the repository behind it does.
    checkout: companyClosed ? '' : (cfg.overlay?.companyDir ?? cfg.agentCwd),
    ...(cfg.overlay ? { cwd: cfg.agentCwd } : {}),
  }
}

/**
 * The agent may pass through the service user's home and the folders on the way to what it needs (it has the right to enter
 * them, and no more), so any other entry there with "other" bits would be open to it by name: a log file or folder
 * made later with the default umask. Removes those bits from every such entry the service owns (its own home: nothing
 * else needs them) and returns what it closed and what it could not. Run at startup and before each CLI starts.
 */
export function closeOpenEntries(serviceHome: string, needed: readonly string[]): { closed: string[]; failed: string[] } {
  // Folder on the way -> the entries in it the agent needs.
  const onTheWay = new Map<string, Set<string>>()
  for (const path of needed) {
    const rel = relative(serviceHome, path)
    if (rel === '' || rel.startsWith('..')) continue
    let dir = serviceHome
    for (const part of rel.split(sep)) {
      if (!onTheWay.has(dir)) onTheWay.set(dir, new Set())
      onTheWay.get(dir)!.add(part)
      dir = join(dir, part)
    }
  }
  const closed: string[] = []
  const failed: string[] = []
  const close = (path: string) => {
    try {
      const st = lstatSync(path)
      // A symlink's own bits mean nothing; its target is checked where it lives. The group bits (the ACL mask) stay.
      if (st.isSymbolicLink() || (st.mode & 0o007) === 0) return
      chmodSync(path, st.mode & 0o7770)
      closed.push(path)
    } catch {
      failed.push(path)
    }
  }
  // The folders on the way keep their bits: the agent must pass through them (by its ACL entry or, for a folder like
  // madison-repos, by "other" bits). What matters is that nothing else in them is open.
  for (const [dir, keep] of onTheWay) {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!keep.has(name)) close(join(dir, name))
    }
  }
  return { closed, failed }
}

/** True when sudo lets the service run a command as the agent without a password: the first part of the setup. */
export async function sudoWorks(agent: AgentUser, exec: Exec = defaultExec): Promise<string | null> {
  try {
    await exec(SUDO, ['-n', '-u', agent.user, '--', '/bin/true'])
    return null
  } catch (err) {
    const e = err as Error & { stderr?: string }
    return `sudo -u ${agent.user} failed: ${(e.stderr || e.message).trim().split('\n')[0]}`
  }
}

/** Kills every process of the agent user: a CLI or a detached shell command a restart left running (the service cannot signal them itself). */
export async function killAgentProcesses(agent: AgentUser, exec: Exec = defaultExec): Promise<void> {
  for (const user of [agent.user, agent.shellUser]) {
    if (!user) continue
    try {
      await exec(SUDO, ['-n', '-u', user, '--', PKILL, '-KILL', '-u', user])
    } catch (err) {
      // pkill exits 1 when nothing matched.
      if ((err as { code?: unknown }).code !== 1) throw err
    }
  }
}

/**
 * As the shell user: none of the given paths can be read or entered, and sudo refuses everything.
 * It tests access only, and prints one line for each problem.
 */
export const SHELL_CHECK_SCRIPT = `
for p do
  if [ -r "$p" ] || { [ -d "$p" ] && [ -x "$p" ]; } || ( : < "$p" ) 2>/dev/null; then echo "readable: $p"; fi
done
if sudo -n -l >/dev/null 2>&1; then echo "sudo has a rule for it"; fi
exit 0
`

/** Checks the shell user (AGENT_SHELL_USER), as that user. Returns the problems, empty without a shell user. */
export async function checkShellUser(agent: AgentUser, closed: readonly string[], exec: Exec = defaultExec): Promise<string[]> {
  if (!agent.shellUser) return []
  try {
    const { stdout } = await exec(SUDO, [
      '-n',
      '-u',
      agent.shellUser,
      '--',
      ENV,
      '-i',
      'PATH=/usr/bin:/bin',
      SH,
      '-c',
      SHELL_CHECK_SCRIPT,
      'shell-check',
      ...closed,
    ])
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => `${agent.shellUser}: ${line}`)
  } catch (err) {
    const e = err as Error & { stderr?: string }
    return [`sudo -u ${agent.shellUser} failed: ${(e.stderr || e.message).trim().split('\n')[0]}`]
  }
}

/** What the shell user must not read: the service's data and keys, the company folder with its git data, the CLI's home with its login, the MCP config files. */
export function shellCheckPaths(cfg: Parameters<typeof agentCheckPaths>[0], envFile: string): string[] {
  const jobs = jobsDirOf(cfg)
  return [...agentCheckPaths(cfg, envFile).closed, cfg.agentUser.home, cfg.agentUser.runDir, ...(jobs ? [jobs] : [])]
}
