import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { promisify } from 'node:util'
import { baseOptions } from '../src/agent.ts'
import {
  agentCheckPaths,
  agentEnv,
  brainRuns,
  jobsDirOf,
  makeJobsDir,
  removeOldJobFolders,
  agentSpawner,
  type AgentUser,
  closeOpenEntries,
  guardHome,
  killAgentProcesses,
  sudoWorks,
  checkAgentUser,
  checkArgs,
  CHECK_SCRIPT,
  claudeLogin,
  claudeVersion,
  clearRunDir,
  cliLaunch,
  type Exec,
  readAgentUser,
  OPEN_SCRIPT,
  SHELL_CHECK_SCRIPT,
  checkShellUser,
  shellCheckPaths,
  type Spawn,
  splitMcpConfig,
} from '../src/agent-user.ts'
import type { Config } from '../src/config.ts'
import { brainPath } from '../src/harness-tools.ts'
import type { Overlay } from '../src/overlay.ts'

const execFileAsync = promisify(execFile)

function agentIn(runDir: string): AgentUser {
  return {
    user: 'claude-agent',
    home: '/home/claude-agent',
    claudeExecutable: '/home/claude-agent/.local/bin/claude',
    path: '/home/claude-agent/.local/bin:/usr/bin:/bin',
    runDir,
    login: 'own',
    shellUser: null,
  }
}

const SIGNAL = new AbortController().signal

test('AGENT_USER unset keeps the service user; set, it gets defaults; root, the service user and bad names are refused', () => {
  assert.equal(readAgentUser({}, 'service', '/home/service'), null)
  assert.equal(readAgentUser({ AGENT_USER: '  ' }, 'service', '/home/service'), null)
  assert.deepEqual(readAgentUser({ AGENT_USER: 'claude-agent' }, 'service', '/home/service'), {
    user: 'claude-agent',
    home: '/home/claude-agent',
    claudeExecutable: '/home/claude-agent/.local/bin/claude',
    path: '/home/claude-agent/.local/bin:/usr/local/bin:/usr/bin:/bin',
    runDir: '/home/service/.local/share/madison-agent-run',
    login: 'own',
    shellUser: null,
  })
  const custom = readAgentUser(
    { AGENT_USER: 'a1', AGENT_HOME: '/srv/a1', AGENT_CLAUDE_EXECUTABLE: '/srv/a1/claude', AGENT_PATH: '/x', AGENT_RUN_DIR: '/run/a1' },
    'service',
    '/home/service',
  )
  assert.deepEqual(custom, {
    user: 'a1',
    home: '/srv/a1',
    claudeExecutable: '/srv/a1/claude',
    path: '/x',
    runDir: '/run/a1',
    login: 'own',
    shellUser: null,
  })
  assert.throws(() => readAgentUser({ AGENT_USER: 'root' }, 'service', '/home/service'), /separate, unprivileged/)
  assert.throws(() => readAgentUser({ AGENT_USER: 'service' }, 'service', '/home/service'), /separate, unprivileged/)
  assert.throws(() => readAgentUser({ AGENT_USER: 'x;rm -rf' }, 'service', '/home/service'), /not a valid user name/)
})

test('without AGENT_PATH the agent gets its own and the system folders, never the PATH of the service', () => {
  assert.equal(
    readAgentUser({ AGENT_USER: 'a1', PATH: '/service/bin' }, 'service', '/home/service')?.path,
    '/home/a1/.local/bin:/usr/local/bin:/usr/bin:/bin',
  )
  assert.equal(readAgentUser({ AGENT_USER: 'a1', AGENT_PATH: '/x' }, 'service', '/home/service')?.path, '/x')
})

test("the agent's env is an allowlist: no service secret, MCP token, Anthropic key or the service's Claude folder", () => {
  const env = agentEnv(
    {
      PATH: '/home/service/.local/bin:/usr/bin',
      HOME: '/home/service',
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      TZ: 'Europe/Madrid',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
      CLAUDE_AGENT_SDK_CLIENT_APP: 'madison-agentd/0.1.10',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CONFIG_DIR: '/home/service/.claude',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
      ANTHROPIC_API_KEY: 'key',
      MADISON_AGENT_TOKEN: 't',
      MCP_ZERNIO_API_KEY: 'z',
      DATABASE_URL: 'postgres://owner',
      CODE_REPO_URL: 'https://token@github.com/x',
      XDG_RUNTIME_DIR: '/run/user/1000',
      UNSET: undefined,
    },
    agentIn('/run'),
  )
  assert.deepEqual(env, {
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TZ: 'Europe/Madrid',
    CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
    CLAUDE_AGENT_SDK_CLIENT_APP: 'madison-agentd/0.1.10',
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    HOME: '/home/claude-agent',
    USER: 'claude-agent',
    LOGNAME: 'claude-agent',
    SHELL: '/bin/bash',
    PATH: '/home/claude-agent/.local/bin:/usr/bin:/bin',
  })
})

test('the inline MCP config moves to a file, in both argument forms', () => {
  const json = '{"mcpServers":{"zernio":{"headers":{"Authorization":"Bearer z"}}}}'
  assert.deepEqual(splitMcpConfig(['--verbose', '--mcp-config', json, '--strict-mcp-config'], '/r/f.json'), {
    args: ['--verbose', '--mcp-config', '/r/f.json', '--strict-mcp-config'],
    json,
  })
  assert.deepEqual(splitMcpConfig([`--mcp-config=${json}`], '/r/f.json'), { args: ['--mcp-config=/r/f.json'], json })
  assert.equal(splitMcpConfig(['--verbose'], '/r/f.json'), null)
  assert.equal(splitMcpConfig(['--mcp-config', '/already/a/file.json'], '/r/f.json'), null)
})

/** A ChildProcess stand-in: the spawner only uses stdin, stdout, stderr and the exit and error events. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    exitCode: null,
  })
  return child
}

test('the spawner runs the CLI through sudo as the agent, with no token on the command line, and removes the config file on exit', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    const agent = agentIn(runDir)
    const calls: { command: string; args: string[]; opts: { cwd?: string; env: Record<string, string> } }[] = []
    const child = fakeChild()
    const run: Spawn = (command, args, opts) => {
      calls.push({ command, args, opts })
      return child as never
    }
    const stderr: string[] = []
    const json = '{"mcpServers":{"zernio":{"headers":{"Authorization":"Bearer SECRET-Z"}}}}'
    agentSpawner(
      agent,
      (line) => stderr.push(line),
      run,
    )({
      command: agent.claudeExecutable,
      args: ['--output-format', 'stream-json', '--mcp-config', json],
      cwd: '/home/service/.local/share/madison-worktrees/s1',
      env: { MCP_ZERNIO_API_KEY: 'SECRET-Z', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
      signal: SIGNAL,
    })
    const [call] = calls
    assert.equal(call!.command, 'sudo')
    assert.deepEqual(call!.args.slice(0, 6), ['-n', '-u', 'claude-agent', '--', '/usr/bin/env', '-i'])
    assert.ok(!call!.args.join(' ').includes('SECRET-Z'), 'no token on the command line')
    assert.ok(call!.args.includes('CLAUDE_CODE_ENTRYPOINT=sdk-ts') && call!.args.includes('HOME=/home/claude-agent'))
    const exe = call!.args.indexOf(agent.claudeExecutable)
    const file = call!.args[exe + 4]!
    assert.deepEqual(call!.args.slice(exe), [agent.claudeExecutable, '--output-format', 'stream-json', '--mcp-config', file])
    assert.ok(file.startsWith(`${runDir}/mcp-`) && file.endsWith('.json'))
    assert.equal(readFileSync(file, 'utf8'), json)
    assert.equal(statSync(file).mode & 0o777, 0o640)
    assert.equal(call!.opts.cwd, '/', 'the service never enters the agent workspace')
    const sh = call!.args.indexOf('/bin/sh')
    assert.deepEqual(call!.args.slice(sh, sh + 5), [
      '/bin/sh',
      '-c',
      'cd -- "$1" && shift && exec "$@"',
      'sh',
      '/home/service/.local/share/madison-worktrees/s1',
    ])
    assert.deepEqual(Object.keys(call!.opts.env).sort(), ['LANG', 'PATH'], 'sudo itself gets nothing of the service env')

    child.stderr.write('first line\n\nsecond line\n')
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(stderr, ['first line', 'second line'])

    child.emit('exit', 0, null)
    assert.equal(existsSync(file), false, 'config file removed when the CLI exits')
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

/** Made-up tokens: one of Anthropic's shape, put together here, and one that only the program was given. */
const ANTHROPIC_SHAPE = ['sk', 'ant', 'oat01', 'f4ke'.repeat(12)].join('-')
const GIVEN = 'a token of a gateway'.replaceAll(' ', '.')

test('the lines of a CLI of the agent user come whole and masked, and the rest of them stays readable', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    const agent = agentIn(runDir)
    const child = fakeChild()
    const lines: string[] = []
    agentSpawner(
      agent,
      (line) => lines.push(line),
      () => child as never,
    )({ command: agent.claudeExecutable, args: [], env: { ANTHROPIC_AUTH_TOKEN: GIVEN }, signal: SIGNAL })
    for (const token of [ANTHROPIC_SHAPE, GIVEN]) {
      child.stderr.write(`the token ${token.slice(0, 9)}`)
      child.stderr.write(`${token.slice(9)} was sent\n${'x '.repeat(245)}${token} end\n`)
    }
    child.stderr.end(`read 3 files, last ${GIVEN}`)
    await new Promise((r) => setTimeout(r, 20))
    const both = ['the token *** was sent', `${'x '.repeat(245)}*** end`]
    assert.deepEqual(lines, [...both, ...both, 'read 3 files, last ***'])
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

test('the pieces that the SDK gives of a CLI are logged as whole and masked lines', () => {
  const lines: string[] = []
  process.env.ANTHROPIC_MADE_UP_TOKEN = GIVEN
  try {
    const cfg = { agentCwd: '/nonexistent', claudeExecutable: 'claude', mcp: { servers: {} }, agentUser: null } as unknown as Config
    const { stderr } = baseOptions(cfg, (line) => lines.push(line))
    for (const [nth, token] of [ANTHROPIC_SHAPE, GIVEN].entries()) {
      stderr!(`${nth}: the token ${token.slice(0, 9)}`)
      stderr!(`${token.slice(9)} was sent\n${nth} ${'x '.repeat(244)}${token} end\n`)
    }
    assert.deepEqual(
      lines,
      [0, 1].flatMap((nth) => [`claude stderr: ${nth}: the token *** was sent`, `claude stderr: ${nth} ${'x '.repeat(244)}*** end`]),
    )
  } finally {
    delete process.env.ANTHROPIC_MADE_UP_TOKEN
  }
})

test('a spawn that throws leaves no config file behind', () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    const spawnIt = agentSpawner(
      agentIn(runDir),
      () => {},
      () => {
        throw new Error('spawn sudo ENOENT')
      },
    )
    assert.throws(() => spawnIt({ command: 'claude', args: ['--mcp-config', '{}'], env: {}, signal: SIGNAL }), /ENOENT/)
    assert.deepEqual(execFileSync('ls', ['-A', runDir], { encoding: 'utf8' }), '')
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

test('end to end without sudo: env -i leaves the CLI only the allowlist, and it reads the config file', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    // Runs what sudo would run: everything after `--`, as the current user.
    const run: Spawn = (_command, args, opts) => spawn(args[4]!, args.slice(5), { ...opts, stdio: ['pipe', 'pipe', 'pipe'] })
    const child = agentSpawner(
      agentIn(runDir),
      () => {},
      run,
    )({
      command: '/bin/sh',
      args: ['-c', 'env | sort; echo ---; cat "$2"', 'sh', '--mcp-config', '{"t":"from-file"}'],
      env: { MADISON_AGENT_TOKEN: 'service-secret', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' },
      signal: SIGNAL,
    })
    let out = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    await new Promise((resolve) => child.once('exit', resolve))
    const [env, config] = out.split('---\n')
    assert.ok(!env!.includes('service-secret') && !env!.includes('MADISON_AGENT_TOKEN'))
    assert.ok(env!.includes('CLAUDE_CODE_ENTRYPOINT=sdk-ts') && env!.includes('USER=claude-agent'))
    assert.equal(config!.trim(), '{"t":"from-file"}')
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

/** Runs the check script as the current user: everything after `--` of the sudo command. */
const execWithoutSudo: Exec = async (_command, args) => {
  const { stdout } = await execFileAsync(args[4]!, args.slice(5), { encoding: 'utf8' })
  return { stdout }
}

/** What `claude auth status --json` (2.1.346) prints for each kind of credential, without the account fields. */
const LOGINS = {
  'claude.ai': { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' },
  'setup-token': { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' },
  'API key': { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' },
  Bedrock: { loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' },
  Vertex: { loggedIn: true, authMethod: 'third_party', apiProvider: 'vertex' },
}
const NO_LOGIN = { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }

/** A claude that only answers the status question, asked with the settings chats load; exit code 1 when not logged in. */
function fakeClaude(file: string, status: { loggedIn: boolean }): void {
  const json = JSON.stringify(status, null, 2)
  writeFileSync(
    file,
    `#!/bin/sh\n[ "$*" = "--setting-sources project auth status --json" ] || exit 2\ncat <<'EOF'\n${json}\nEOF\nexit ${status.loggedIn ? 0 : 1}\n`,
    { mode: 0o755 },
  )
}

test('the startup check accepts every kind of Claude login, and names a missing one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-login-'))
  try {
    execFileSync('git', ['init', '-q', root])
    const claude = join(root, 'claude')
    const paths = { closed: [], own: [], readable: [], executable: claude, checkout: root }
    for (const [kind, status] of Object.entries(LOGINS)) {
      fakeClaude(claude, status)
      assert.deepEqual(await checkAgentUser(agentIn(root), paths, {}, execWithoutSudo), [], kind)
    }
    fakeClaude(claude, NO_LOGIN)
    const problems = await checkAgentUser(agentIn(root), paths, {}, execWithoutSudo)
    assert.equal(problems.length, 1)
    assert.match(problems[0]!, /has no Claude login of its own \(run: sudo -u \S+ -i claude, then \/login; docs\/user\/claude-login\.md\)$/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the startup check asks with the environment chats get: a cloud switch reaches the CLI, a token or key does not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-login-'))
  try {
    execFileSync('git', ['init', '-q', root])
    const claude = join(root, 'claude')
    writeFileSync(
      claude,
      '#!/bin/sh\n[ -n "$CLAUDE_CODE_USE_BEDROCK$CLAUDE_CODE_OAUTH_TOKEN$ANTHROPIC_API_KEY" ] && echo \'{"loggedIn": true}\'\n',
      { mode: 0o755 },
    )
    const agent = { ...agentIn(root), path: process.env.PATH! }
    const check = (env: Record<string, string>) =>
      checkAgentUser(agent, { closed: [], own: [], readable: [], executable: claude, checkout: root }, env, execWithoutSudo)
    assert.deepEqual(await check({ CLAUDE_CODE_USE_BEDROCK: '1' }), [])
    for (const env of [{ CLAUDE_CODE_OAUTH_TOKEN: 'fake' }, { ANTHROPIC_API_KEY: 'fake' }, {}] as Record<string, string>[]) {
      assert.match((await check(env)).join(), /has no Claude login of its own/)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("without AGENT_USER the login is the CLI's own answer: any credential is in, only a clear no is out", async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-login-'))
  try {
    const claude = join(root, 'claude')
    const ask = () => claudeLogin(claude, root, { PATH: process.env.PATH })
    const methods: Record<string, string> = {}
    for (const [kind, status] of Object.entries(LOGINS)) {
      fakeClaude(claude, status)
      const login = await ask()
      methods[kind] = login.state === 'in' ? login.method : login.state
    }
    assert.deepEqual(methods, {
      'claude.ai': 'claude.ai',
      'setup-token': 'oauth_token',
      'API key': 'api_key',
      Bedrock: 'bedrock',
      Vertex: 'vertex',
    })

    fakeClaude(claude, NO_LOGIN)
    assert.deepEqual(await ask(), { state: 'out' })

    for (const script of ['echo "not json"', 'echo null', 'echo "{}"', 'exit 3']) {
      writeFileSync(claude, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
      assert.equal((await ask()).state, 'unknown', script)
    }
    const missing = await claudeLogin(join(root, 'no-claude'), root, {})
    assert.ok(missing.state === 'unknown' && missing.reason.includes('ENOENT'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the version of Claude Code is the number that `claude --version` prints, or null', async () => {
  const answer = (stdout: string | Error) => async () => {
    if (stdout instanceof Error) throw stdout
    return { stdout }
  }
  const seen: string[][] = []
  const exec = async (_command: string, args: string[]) => {
    seen.push(args)
    return { stdout: '2.1.346 (Claude Code)\n' }
  }
  assert.equal(await claudeVersion('claude', '/', {}, exec), '2.1.346')
  assert.deepEqual(seen, [['--version']])
  assert.equal(await claudeVersion('claude', '/', {}, answer('no version here')), null)
  assert.equal(await claudeVersion('claude', '/', {}, answer('')), null)
  assert.equal(await claudeVersion('claude', '/', {}, answer(new Error('spawn claude ENOENT'))), null)
})

test('the startup check reports readable closed paths, missing access, a git problem and secret-looking files, never contents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-check-'))
  try {
    const runDir = join(root, 'run')
    const checkout = join(root, 'checkout')
    const worktrees = join(root, 'worktrees')
    for (const d of [
      runDir,
      checkout,
      worktrees,
      join(checkout, '.claude'),
      join(checkout, 'server', 'node_modules', 'sdk'),
      join(root, 'secrets'),
    ])
      mkdirSync(d, { recursive: true })
    execFileSync('git', ['init', '-q', checkout])
    writeFileSync(join(checkout, 'CLAUDE.md'), '# M\n')
    writeFileSync(join(checkout, '.claude', 'settings.json'), '{}')
    writeFileSync(join(checkout, 'server', 'node_modules', 'sdk', 'credentials.js'), 'code')
    writeFileSync(join(root, 'env'), 'MADISON_AGENT_TOKEN=do-not-print')
    const claude = join(root, 'claude')
    fakeClaude(claude, LOGINS['claude.ai'])
    const agent = { ...agentIn(runDir), claudeExecutable: claude }
    const paths = {
      closed: [join(root, 'env'), join(root, 'secrets'), join(root, 'missing')],
      own: [worktrees, join(root, 'nope')],
      readable: [join(checkout, 'CLAUDE.md'), join(checkout, '.claude', 'settings.json')],
      executable: claude,
      checkout,
    }
    // As the same user every closed path is open: that is what the check must catch.
    let problems = await checkAgentUser(agent, paths, {}, execWithoutSudo)
    assert.deepEqual(problems, [
      `readable: ${join(root, 'env')}`,
      `readable: ${join(root, 'secrets')}`,
      `not a folder the agent owns and writes: ${join(root, 'nope')}`,
    ])
    assert.ok(!problems.join('\n').includes('do-not-print'))
    assert.deepEqual(execFileSync('ls', ['-A', runDir], { encoding: 'utf8' }), '', 'the probe file is removed')

    writeFileSync(join(checkout, '.env.local'), 'X=1')
    writeFileSync(join(checkout, 'key.pem'), 'x')
    // A tracked file is repo content, not a secret on the computer.
    writeFileSync(join(checkout, '.env.example'), 'X=')
    execFileSync('git', ['-C', checkout, 'add', '.env.example'])
    problems = await checkAgentUser(
      agent,
      { ...paths, closed: [], own: [], executable: join(root, 'no-claude'), checkout },
      {},
      execWithoutSudo,
    )
    assert.deepEqual(problems.sort(), [
      `not executable: ${join(root, 'no-claude')}`,
      `secret-looking file readable: ${join(checkout, '.env.local')}`,
      `secret-looking file readable: ${join(checkout, 'key.pem')}`,
    ])

    problems = await checkAgentUser(agent, { ...paths, closed: [], own: [], checkout: join(root, 'secrets') }, {}, execWithoutSudo)
    assert.deepEqual(problems, [`git does not work in ${join(root, 'secrets')} (safe.directory?)`])

    problems = await checkAgentUser(agent, { ...paths, closed: [], own: [], executable: '/bin/true' }, {}, execWithoutSudo)
    assert.ok(
      problems.includes(
        '/bin/true has no Claude login of its own (run: sudo -u ' +
          execFileSync('id', ['-un'], { encoding: 'utf8' }).trim() +
          ' -i claude, then /login; docs/user/claude-login.md)',
      ),
      problems.join('\n'),
    )

    rmSync(join(checkout, '.env.local'))
    rmSync(join(checkout, 'key.pem'))
    problems = await checkAgentUser({ ...agent, runDir: join(root, 'no-run-dir') }, { ...paths, closed: [], own: [] }, {}, execWithoutSudo)
    assert.equal(problems.length, 1)
    assert.match(problems[0]!, /^cannot write in /)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a sudo that refuses is one problem; the check runs through sudo -n as the agent with a clean env', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    const seen: string[][] = []
    const exec: Exec = async (command, args) => {
      seen.push([command, ...args])
      throw Object.assign(new Error('Command failed'), { stderr: 'sudo: a password is required\n' })
    }
    const problems = await checkAgentUser(
      agentIn(runDir),
      { closed: [], own: [], readable: [], executable: '/bin/true', checkout: '/' },
      {},
      exec,
    )
    assert.deepEqual(problems, ['sudo -u claude-agent failed: sudo: a password is required'])
    assert.deepEqual(seen[0]!.slice(0, 7), ['sudo', '-n', '-u', 'claude-agent', '--', '/usr/bin/env', '-i'])
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

test('the check closes the env file and its folder, ~/secrets, the data folder, the Claude login, ~/.config and /proc environ', () => {
  const paths = agentCheckPaths(
    {
      agentUser: agentIn('/run'),
      agentCwd: '/home/service/app/madison',
      worktreesDir: '/home/service/.local/share/madison-worktrees',
      dataDir: '/home/service/.local/share/madison-agentd',
    },
    '/home/service/.config/madison-agentd/env',
    '/home/service',
    4242,
  )
  assert.deepEqual(paths.closed, [
    '/home/service/.config/madison-agentd/env',
    '/home/service/.config/madison-agentd',
    '/home/service/secrets',
    '/home/service/.local/share/madison-agentd',
    '/home/service/.claude',
    '/home/service/.config',
    '/proc/4242/environ',
  ])
  assert.deepEqual(paths.own, ['/home/service/.local/share/madison-worktrees'])
  assert.equal(paths.checkout, '/home/service/app/madison')
})

test('stale config files are cleared at startup, other files stay', () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    writeFileSync(join(runDir, 'mcp-0a1b.json'), '{}')
    writeFileSync(join(runDir, 'keep.txt'), 'x')
    clearRunDir(agentIn(runDir))
    assert.deepEqual(execFileSync('ls', ['-A', runDir], { encoding: 'utf8' }).trim(), 'keep.txt')
    clearRunDir(agentIn(join(runDir, 'missing')))
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

test('without AGENT_USER the CLI starts exactly as before: the configured claude, the SDK own spawn', () => {
  assert.deepEqual(
    cliLaunch({ claudeExecutable: '/home/service/.local/bin/claude', agentUser: null }, () => {}),
    { pathToClaudeCodeExecutable: '/home/service/.local/bin/claude' },
  )
  const cfg = { agentCwd: '/nonexistent', claudeExecutable: 'claude', mcp: { servers: {} }, agentUser: null } as unknown as Config
  const options = baseOptions(cfg, () => {})
  assert.equal(options.spawnClaudeCodeProcess, undefined)
  assert.equal(options.pathToClaudeCodeExecutable, 'claude')
  assert.equal(typeof options.stderr, 'function')
})

test('with AGENT_USER the CLI starts through the spawner and the agent claude', () => {
  assert.deepEqual(
    cliLaunch({ claudeExecutable: '/home/service/.local/bin/claude', agentUser: null }, () => {}),
    { pathToClaudeCodeExecutable: '/home/service/.local/bin/claude' },
  )
  const launch = cliLaunch({ claudeExecutable: '/home/service/.local/bin/claude', agentUser: agentIn('/run') }, () => {})
  assert.equal(launch.pathToClaudeCodeExecutable, '/home/claude-agent/.local/bin/claude')
  assert.equal(typeof launch.spawnClaudeCodeProcess, 'function')

  const cfg = { agentCwd: '/nonexistent', claudeExecutable: 'claude', mcp: { servers: {} }, agentUser: null } as unknown as Config
  assert.equal(baseOptions(cfg, () => {}).spawnClaudeCodeProcess, undefined)
  assert.equal(baseOptions(cfg, () => {}).pathToClaudeCodeExecutable, 'claude')
  const isolated = baseOptions({ ...cfg, agentUser: agentIn('/run') }, () => {})
  assert.equal(typeof isolated.spawnClaudeCodeProcess, 'function')
  assert.equal(isolated.pathToClaudeCodeExecutable, '/home/claude-agent/.local/bin/claude')
})

test('"other" access is removed from every entry beside the way to what the agent needs; the way itself keeps its bits', () => {
  const home = mkdtempSync(join(tmpdir(), 'svc-home-'))
  try {
    const mk = (p: string, mode: number, file = false) => {
      if (file) writeFileSync(join(home, p), 'x', { mode })
      else mkdirSync(join(home, p), { recursive: true })
      chmodSync(join(home, p), mode)
    }
    mk('app/madison', 0o775)
    mk('app/other', 0o775)
    mk('.local/share/madison-worktrees', 0o775)
    mk('.local/share/madison-agentd', 0o700)
    mk('.local/bin', 0o755)
    mk('.claude', 0o755)
    mk('.local/share/madison-repos/product-code', 0o775)
    mk('.local/share/madison-repos/old-mirror', 0o775)
    chmodSync(join(home, '.local/share/madison-repos'), 0o775)
    mk('tool.log', 0o664, true)
    mk('.local/share/next-dev.log', 0o664, true)
    chmodSync(join(home, 'app'), 0o775)
    chmodSync(join(home, '.local'), 0o755)
    chmodSync(join(home, '.local/share'), 0o755)
    chmodSync(home, 0o750)
    symlinkSync('/etc/hostname', join(home, 'link'))
    const needed = [
      join(home, 'app/madison'),
      join(home, '.local/share/madison-worktrees'),
      join(home, '.local/share/madison-repos/product-code'),
      '/elsewhere',
    ]
    const { closed, failed } = closeOpenEntries(home, needed)
    assert.deepEqual(failed, [])
    assert.deepEqual(closed.map((p) => p.slice(home.length + 1)).sort(), [
      '.claude',
      '.local/bin',
      '.local/share/madison-repos/old-mirror',
      '.local/share/next-dev.log',
      'app/other',
      'tool.log',
    ])
    const mode = (p: string) => statSync(join(home, p)).mode & 0o777
    assert.equal(mode('app/madison'), 0o775, 'what the agent needs keeps its bits')
    assert.equal(mode('.local/share/madison-worktrees'), 0o775)
    assert.equal(mode('.claude'), 0o750)
    assert.equal(mode('tool.log'), 0o660)
    assert.equal(mode('app'), 0o775, 'a folder on the way keeps its bits: the agent passes through it')
    assert.equal(mode('.local/share/madison-repos'), 0o775)
    assert.equal(mode('.local/share/madison-repos/product-code'), 0o775)
    assert.deepEqual(closeOpenEntries(home, needed).closed, [], 'a second run finds nothing')

    const logs: string[] = []
    chmodSync(join(home, '.claude'), 0o755)
    assert.deepEqual(
      guardHome(
        {
          claudeExecutable: 'c',
          agentUser: agentIn(join(home, 'run')),
          agentCwd: join(home, 'app/madison'),
          worktreesDir: join(home, '.local/share/madison-worktrees'),
          codeRepoDir: join(home, '.local/share/madison-repos/product-code'),
        },
        agentIn(join(home, 'run')),
        (m) => logs.push(m),
        home,
      ),
      [],
    )
    assert.deepEqual(logs, [`agent user: removed "other" access from ${join(home, '.claude')}`])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("the agent's left-over processes are killed as the agent; none left is not an error", async () => {
  const seen: string[][] = []
  await killAgentProcesses(agentIn('/run'), async (command, args) => {
    seen.push([command, ...args])
    throw Object.assign(new Error('Command failed'), { code: 1 })
  })
  assert.deepEqual(seen, [['sudo', '-n', '-u', 'claude-agent', '--', '/usr/bin/pkill', '-KILL', '-u', 'claude-agent']])
  await assert.rejects(
    killAgentProcesses(agentIn('/run'), async () => {
      throw Object.assign(new Error('sudo: a password is required'), { code: 2 })
    }),
    /password/,
  )
})

test('sudoWorks says why sudo refused, and null when it ran', async () => {
  assert.equal(await sudoWorks(agentIn('/run'), async () => ({ stdout: '' })), null)
  const seen: string[][] = []
  const why = await sudoWorks(agentIn('/run'), async (command, args) => {
    seen.push([command, ...args])
    throw Object.assign(new Error('Command failed'), { stderr: 'sudo: unknown user claude-agent\n' })
  })
  assert.equal(why, 'sudo -u claude-agent failed: sudo: unknown user claude-agent')
  assert.deepEqual(seen, [['sudo', '-n', '-u', 'claude-agent', '--', '/bin/true']])
})

test('the code mirror must be readable once it is cloned', () => {
  const root = mkdtempSync(join(tmpdir(), 'mirror-'))
  try {
    const cfg = {
      agentUser: agentIn('/run'),
      agentCwd: '/c',
      worktreesDir: '/w',
      dataDir: '/d',
      codeRepoUrl: 'https://github.com/x/y.git',
      codeRepoDir: join(root, 'mirror'),
    }
    assert.deepEqual(agentCheckPaths(cfg, '/e/env').readable, ['/c/CLAUDE.md', '/c/.claude/settings.json'], 'not cloned yet: not checked')
    mkdirSync(join(root, 'mirror', '.git'), { recursive: true })
    assert.deepEqual(agentCheckPaths(cfg, '/e/env').readable, [
      '/c/CLAUDE.md',
      '/c/.claude/settings.json',
      join(root, 'mirror', '.git', 'HEAD'),
    ])
    assert.deepEqual(
      agentCheckPaths({ ...cfg, codeRepoUrl: '' }, '/e/env').readable,
      ['/c/CLAUDE.md', '/c/.claude/settings.json'],
      'mirror off',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the login check runs in the folder the CLI runs in, when that is not the checkout', () => {
  const paths = { closed: [], own: [], readable: [], executable: '/x', checkout: '/company' }
  assert.deepEqual(checkArgs(agentIn('/run'), paths, {}).slice(-2), ['/x', '/company'], 'without one, the arguments as before')
  const root = mkdtempSync(join(tmpdir(), 'login-cwd-'))
  try {
    const claude = join(root, 'claude')
    writeFileSync(claude, '#!/bin/sh\n[ -f here ] && echo \'{"loggedIn": true}\'\n', { mode: 0o755 })
    for (const d of ['company', 'live']) mkdirSync(join(root, d))
    writeFileSync(join(root, 'live', 'here'), '')
    execFileSync('git', ['init', '-q', join(root, 'company')])
    const check = (...args: string[]) =>
      execFileSync('/bin/sh', ['-c', CHECK_SCRIPT, 'sh', '0', '0', '0', '0', claude, join(root, 'company'), ...args], { encoding: 'utf8' })
    assert.equal(check(join(root, 'live')), '')
    assert.match(check(), /no Claude login/)
    const without = CHECK_SCRIPT.replaceAll('/usr/bin/python3', join(root, 'python3'))
    const args = ['-c', without, 'sh', '0', '0', '0', '0', claude, join(root, 'company'), join(root, 'live')]
    assert.match(execFileSync('/bin/sh', args, { encoding: 'utf8' }), /python3 is missing: .*install python3/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a shell user is a third user, and the service's login goes to the CLI only with one", () => {
  const read = (env: Record<string, string>) => readAgentUser({ AGENT_USER: 'claude', ...env }, 'service', '/home/service')
  const both = read({ AGENT_SHELL_USER: 'agent', AGENT_CLAUDE_LOGIN: 'service' })
  assert.equal(both?.shellUser, 'agent')
  assert.equal(both?.login, 'service')
  for (const name of ['root', 'claude', 'service', 'x y']) assert.throws(() => read({ AGENT_SHELL_USER: name }), /third, unprivileged user/)
  assert.throws(() => read({ AGENT_CLAUDE_LOGIN: 'service' }), /needs AGENT_SHELL_USER/)
  assert.throws(() => read({ AGENT_CLAUDE_LOGIN: 'yes' }), /must be own or service/)
})

test("the service's login reaches the CLI through the environment of sudo: its name is on the command line, its value never", () => {
  const env = {
    CLAUDE_CODE_OAUTH_TOKEN: 'V-oauth',
    ANTHROPIC_API_KEY: 'V-key',
    AWS_SECRET_ACCESS_KEY: 'V-aws',
    ANTHROPIC_BASE_URL: 'http://V-url',
    CLAUDE_CODE_USE_BEDROCK: '1',
    MADISON_AGENT_TOKEN: 'V-service',
    MCP_ZERNIO_API_KEY: 'V-zernio',
  }
  const start = (agent: AgentUser) => {
    let call: { args: string[]; env: Record<string, string> } | undefined
    agentSpawner(
      agent,
      () => {},
      (_command, args, opts) => {
        call = { args, env: opts.env }
        return fakeChild() as never
      },
    )({ command: agent.claudeExecutable, args: ['--verbose'], cwd: '/w', env, signal: SIGNAL })
    return call!
  }
  const service = start({ ...agentIn('/run'), login: 'service', shellUser: 'agent' })
  assert.deepEqual(service.args.slice(0, 6), [
    '-n',
    '-u',
    'claude-agent',
    '--preserve-env=CLAUDE_CODE_OAUTH_TOKEN,ANTHROPIC_API_KEY,AWS_SECRET_ACCESS_KEY,ANTHROPIC_BASE_URL',
    '--',
    '/usr/bin/env',
  ])
  assert.ok(!service.args.includes('-i'))
  assert.ok(service.args.includes('CLAUDE_CODE_USE_BEDROCK=1'))
  assert.ok(!service.args.join(' ').includes('V-'), 'no value on the command line')
  assert.deepEqual(
    Object.keys(service.env).sort(),
    ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'AWS_SECRET_ACCESS_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'LANG', 'PATH'],
    'the login and nothing else of the service',
  )
  const own = start(agentIn('/run'))
  assert.deepEqual(own.args.slice(0, 6), ['-n', '-u', 'claude-agent', '--', '/usr/bin/env', '-i'], 'as before without the setting')
  assert.deepEqual(Object.keys(own.env).sort(), ['LANG', 'PATH'])
})

test('the shell user check names what that user can read, and runs only with one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shell-check-'))
  try {
    mkdirSync(join(root, 'closed'), { mode: 0o000 })
    mkdirSync(join(root, 'open'))
    const problems = execFileSync(
      '/bin/sh',
      ['-c', SHELL_CHECK_SCRIPT, 'sh', join(root, 'closed'), join(root, 'closed', 'below'), join(root, 'open')],
      { encoding: 'utf8' },
    ).split('\n')
    assert.ok(problems.includes(`readable: ${join(root, 'open')}`))
    assert.ok(!problems.some((line) => line.includes(join(root, 'closed'))))

    const calls: string[][] = []
    const exec: Exec = async (_command, args) => (calls.push(args), { stdout: 'readable: /x\n' })
    assert.deepEqual(await checkShellUser(agentIn('/run'), ['/x'], exec), [])
    assert.equal(calls.length, 0)
    const agent: AgentUser = { ...agentIn('/run'), shellUser: 'agent' }
    assert.deepEqual(await checkShellUser(agent, ['/x'], exec), ['agent: readable: /x'])
    assert.deepEqual(calls[0]!.slice(0, 3), ['-n', '-u', 'agent'])
    await killAgentProcesses(agent, exec)
    assert.deepEqual(
      calls.slice(1).map((args) => args[2]),
      ['claude-agent', 'agent'],
    )
    const overlay = { companyDir: '/company', split: true } as Overlay
    const cfg = { agentUser: agent, agentCwd: '/c', worktreesDir: '/w', dataDir: '/d', overlay }
    const closed = shellCheckPaths(cfg, '/e/env')
    assert.ok(closed.includes('/company'))
    assert.equal(agentCheckPaths(cfg, '/e/env').checkout, '')
    const oneUser = agentCheckPaths({ ...cfg, agentUser: agentIn('/run') }, '/e/env')
    assert.ok(!oneUser.closed.includes('/company') && oneUser.checkout === '/company', 'as before without a shell user')
    for (const path of ['/d', '/e/env', agent.home, '/run', `/proc/${process.pid}/environ`]) assert.ok(closed.includes(path), path)
  } finally {
    chmodSync(join(root, 'closed'), 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

test("a shared workspace: the agent's files are open to the group, the settings are closed to everybody, and no link is followed", () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-'))
  const ws = join(root, 'ws')
  const mode = (path: string) => (statSync(join(ws, path)).mode & 0o7777).toString(8)
  try {
    for (const dir of ['knowledge/a', '.claude/skills/x']) mkdirSync(join(ws, dir), { recursive: true, mode: 0o755 })
    for (const file of ['CLAUDE.md', 'other.txt', 'knowledge/a/b.md', '.claude/settings.json', '.claude/skills/x/SKILL.md']) {
      writeFileSync(join(ws, file), 'x')
      chmodSync(join(ws, file), 0o644)
    }
    for (const dir of ['.', 'knowledge', 'knowledge/a', '.claude', '.claude/skills', '.claude/skills/x']) chmodSync(join(ws, dir), 0o755)
    for (const file of ['secret', 'second-name']) writeFileSync(join(root, file), 'x', { mode: 0o600 })
    writeFileSync(join(ws, 'knowledge/run.sh'), 'x', { mode: 0o700 })
    symlinkSync(join(root, 'secret'), join(ws, 'knowledge/link'))
    symlinkSync('../.claude', join(ws, 'knowledge/folder-link'))
    linkSync(join(root, 'second-name'), join(ws, 'knowledge/hard-link'))
    const open = () => execFileSync('/bin/sh', ['-c', OPEN_SCRIPT, 'sh', ws])
    open()
    open()
    assert.deepEqual(
      [
        '.',
        'CLAUDE.md',
        'other.txt',
        'knowledge/a',
        'knowledge/a/b.md',
        'knowledge/run.sh',
        '.claude',
        '.claude/settings.json',
        '.claude/skills',
        '.claude/skills/x/SKILL.md',
      ].map(mode),
      ['3775', '664', '644', '775', '664', '770', '555', '444', '775', '664'],
    )
    assert.equal(statSync(join(root, 'secret')).mode & 0o777, 0o600)
    assert.equal(statSync(join(root, 'second-name')).mode & 0o777, 0o600)
    assert.throws(() => writeFileSync(join(ws, '.claude/settings.local.json'), '{}'), /EACCES/)
    assert.throws(() => writeFileSync(join(ws, 'knowledge/folder-link/settings.json'), '{}'), /EACCES/)

    const bare = join(root, 'bare')
    mkdirSync(bare)
    execFileSync('/bin/sh', ['-c', OPEN_SCRIPT, 'sh', bare])
    assert.equal(statSync(join(bare, '.claude')).mode & 0o777, 0o555, 'without one, an empty closed folder keeps the name')
    execFileSync('/bin/sh', ['-c', OPEN_SCRIPT, 'sh', join(root, 'gone')])
  } finally {
    execFileSync('chmod', ['-R', 'u+rwX', root])
    rmSync(root, { recursive: true, force: true })
  }
})

test("a missing login stops the service only when it is the agent user's own", async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'agent-run-'))
  try {
    const paths = { closed: [], own: [], readable: [], executable: '/x', checkout: '' }
    const exec: Exec = async () => ({ stdout: '/x has no Claude login of its own (run: …)\nreadable: /secrets\n' })
    assert.equal((await checkAgentUser(agentIn(runDir), paths, {}, exec)).length, 2)
    assert.deepEqual(
      await checkAgentUser({ ...agentIn(runDir), login: 'service', shellUser: 'agent' }, paths, {}, exec),
      ['readable: /secrets'],
      'what is open still stops it',
    )
  } finally {
    rmSync(runDir, { recursive: true, force: true })
  }
})

// ---- The jobs' folder

/** A script run here as the current user, as sudo -u <agent> would run it. */
const localRun = async (script: string, args: string[]): Promise<Buffer> =>
  (await execFileAsync('/bin/sh', ['-c', script, 'sh', ...args], { encoding: 'buffer' })).stdout

test("the jobs' folder exists only with a shell user, and both checks name it", () => {
  const cfg = { agentUser: agentIn('/run'), agentCwd: '/c', worktreesDir: '/w', dataDir: '/d' }
  assert.equal(jobsDirOf(cfg), null, 'without a shell user: no change')
  assert.deepEqual(agentCheckPaths(cfg, '/e/env').private, [])
  assert.ok(!shellCheckPaths(cfg, '/e/env').includes('/w/.jobs'))
  const shared = { ...cfg, agentUser: { ...agentIn('/run'), shellUser: 'agent' } }
  assert.equal(jobsDirOf(shared), '/w/.jobs')
  assert.deepEqual(agentCheckPaths(shared, '/e/env').private, ['/w/.jobs'])
  assert.ok(shellCheckPaths(shared, '/e/env').includes('/w/.jobs'), 'the shell user must not list or enter it')
  assert.ok(checkArgs(shared.agentUser, agentCheckPaths(shared, '/e/env'), {}).includes('/w/.jobs'))
})

test("the start check names a jobs' folder with the wrong mode or a link, and says how to fix it", async () => {
  const root = mkdtempSync(join(tmpdir(), 'jobs-check-'))
  try {
    execFileSync('git', ['init', '-q', root])
    const claude = join(root, 'claude')
    fakeClaude(claude, LOGINS['claude.ai'])
    const jobs = join(root, '.jobs')
    const check = () =>
      checkAgentUser(
        agentIn(root),
        { closed: [], own: [], private: [jobs], readable: [], executable: claude, checkout: root },
        {},
        execWithoutSudo,
      )
    const me = userInfo().username
    assert.deepEqual(await check(), [`job folder missing: ${jobs} (make it: sudo -u ${me} mkdir -m 700 ${jobs})`])
    chmodSync(root, 0o770)
    assert.deepEqual(
      (await check())[0],
      `the folder above the job folders lets others write: ${root} (run: sudo -u ${me} chmod go-w ${root})`,
    )
    chmodSync(root, 0o700)
    await makeJobsDir(agentIn(root), jobs, localRun)
    assert.equal(statSync(jobs).mode & 0o7777, 0o700, 'made closed')
    assert.deepEqual(await check(), [])
    chmodSync(jobs, 0o750)
    await makeJobsDir(agentIn(root), jobs, localRun)
    assert.equal(statSync(jobs).mode & 0o777, 0o750, 'one that is there stays as it is: the check judges it')
    assert.deepEqual(await check(), [`job folder is open to others or closed to ${me}: ${jobs} (run: sudo -u ${me} chmod 700 ${jobs})`])
    chmodSync(jobs, 0o700)
    const job = join(jobs, `job-${'b2'.repeat(12)}`)
    mkdirSync(job, { mode: 0o700 })
    chmodSync(job, 0o2775)
    assert.deepEqual(await check(), [`job folder is open to others or closed to ${me}: ${job} (run: sudo -u ${me} chmod 700 ${job})`])
    chmodSync(job, 0o700)
    assert.deepEqual(await check(), [])
    rmSync(job, { recursive: true })
    rmSync(jobs, { recursive: true })
    mkdirSync(join(root, 'elsewhere'), { mode: 0o700 })
    symlinkSync(join(root, 'elsewhere'), jobs)
    assert.deepEqual(await check(), [`job folder is a link: ${jobs} (remove the link: sudo -u ${me} rm ${jobs})`])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the old job workspaces next to the chats go: only a folder named job-<id>, never a link or a chat folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'old-jobs-'))
  try {
    const old = `job-${'c3'.repeat(12)}`
    const keep = ['job-x-something', `job-${'c3'.repeat(12)}0`, 'c3'.repeat(12), '.jobs']
    for (const name of [old, ...keep]) mkdirSync(join(root, name, 'knowledge'), { recursive: true })
    writeFileSync(join(root, old, 'knowledge', 'a.md'), 'a\n')
    // A link with the name of a job, to a folder that must stay, and a plain file with such a name.
    const target = join(root, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.md'), 'k\n')
    const linked = `job-${'d4'.repeat(12)}`
    symlinkSync(target, join(root, linked))
    writeFileSync(join(root, `job-${'e5'.repeat(12)}`), 'file')
    const removed = await removeOldJobFolders(agentIn('/run'), root, localRun, localRun)
    assert.deepEqual(removed, [old])
    assert.equal(existsSync(join(root, old)), false)
    for (const name of [...keep, linked, `job-${'e5'.repeat(12)}`]) assert.ok(existsSync(join(root, name)), name)
    assert.equal(readFileSync(join(target, 'keep.md'), 'utf8'), 'k\n', 'the link is not followed')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the file tools of a Codex chat run as the shell user, which the jobs' folder keeps out; a Codex job's as the agent user", () => {
  const agent: AgentUser = { ...agentIn('/run'), shellUser: 'agent' }
  assert.equal(brainRuns(agent, '/w/s1', '/w/.jobs').user, 'agent', 'a chat: the shell user')
  assert.equal(brainRuns(agent, '/w/.jobs/job-1', '/w/.jobs').user, 'claude-agent', 'a job in the jobs folder: the agent user')
  assert.equal(brainRuns(agentIn('/run'), '/w/s1', null).user, 'claude-agent', 'without a shell user: as before')
  // The tools take only a relative path under the brain's folders: nothing names the jobs' folder from a chat.
  for (const path of ['../.jobs/job-1/knowledge/a.md', '/w/.jobs/job-1/knowledge/a.md', 'knowledge/../../.jobs/x.md'])
    assert.ok('error' in brainPath(path, { write: true }), path)
})
