import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { childEnv, shellDecision } from '../src/guard.ts'
import { openToShell } from '../src/shell-folders.ts'

const before = process.env.DATA_DIR
afterEach(() => {
  openToShell([])
  if (before === undefined) delete process.env.DATA_DIR
  else process.env.DATA_DIR = before
})

const decide = (command: string, cwd = '/company') => shellDecision({ command }, cwd).behavior

test("the shell stays out of the service's data folder, and works in the folders of the chats", () => {
  const data = `${homedir()}/.local/share/madison-agentd`
  delete process.env.DATA_DIR
  for (const command of [
    `cat ${data}/agentd-logs/today.log`,
    'cat ~/.local/share/madison-agentd/codex/auth.json',
    'cat ~/.local/share/madison-agentd/*/auth.json',
    'cd ~/.local/share/madison-agentd && sqlite3 chats.db .dump',
    'cp -r ~/.local/share/madison-agentd /tmp/x',
    'grep -r token ~/.local/share',
    `python3 -c "print(open('${data}/codex/auth.json').read())"`,
    `node -e "console.log(require('fs').readFileSync('${data}/codex/auth.json', 'utf8'))"`,
  ])
    assert.equal(decide(command), 'deny', command)

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shell-folders-')))
  try {
    for (const dir of ['real/chats/s1', 'real/company']) mkdirSync(join(root, dir), { recursive: true })
    symlinkSync(join(root, 'real'), join(root, 'link'))
    process.env.DATA_DIR = join(root, 'link')
    openToShell([join(root, 'link', 'chats'), join(root, 'real', 'company')])
    for (const place of ['link/agent.db', 'real/agent.db', 'real/chats/../agent.db', 'real/*/../agent.db'])
      assert.equal(decide(`cat ${join(root, '.')}/${place}`), 'deny', place)
    for (const place of ['link', 'real', '.']) assert.equal(decide(`grep -r x ${root}/${place}`), 'deny', place)
    for (const place of ['link/chats/s1/a.md', 'real/chats/s1/a.md', 'real/company/CLAUDE.md', 'other/a.md'])
      assert.equal(decide(`cat ${root}/${place}`), 'allow', place)
    for (const command of [
      'grep -r x .',
      'cat CLAUDE.md',
      'python3 -c "print(1)"',
      `python3 -c "print(open('${root}/real/company/a.md').read())"`,
    ])
      assert.equal(decide(command, join(root, 'real/chats/s1')), 'allow', command)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the CLI gets a list of variables, and those that the settings add', () => {
  const kept = {
    PATH: '/bin',
    HOME: '/home/me',
    LC_ALL: 'C.UTF-8',
    TZ: 'UTC',
    TMPDIR: '/tmp',
    https_proxy: 'http://proxy.example:3128',
    NODE_EXTRA_CA_CERTS: '/ca.pem',
    CLAUDE_CODE_USE_VERTEX: '1',
    CLOUD_ML_REGION: 'global',
    GOOGLE_APPLICATION_CREDENTIALS: '/key.json',
    ANTHROPIC_BASE_URL: 'https://gateway.example',
    AWS_REGION: 'eu-west-1',
    AZURE_CLIENT_ID: 'id',
    BASH_MAX_TIMEOUT_MS: '1000',
    OTEL_METRICS_EXPORTER: 'otlp',
  }
  const left = {
    CODE_REPO_URL: 'https://user:pass@git.example/x.git',
    DATABASE_URL: 'postgres://db.example/x',
    GH_TOKEN: 'x',
    SSH_AUTH_SOCK: '/run/agent',
    OTEL_EXPORTER_OTLP_HEADERS: 'authorization=x',
    MADISON_PROVIDER: 'claude',
    ACME_URL: 'https://acme.example',
  }
  const own = { ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_AGENT_SDK_CLIENT_APP: 'madison-agentd/0.1.10' }
  assert.deepEqual(childEnv({ ...kept, ...left }), { ...kept, ...own })
  const added = childEnv({ ...kept, ...left, AGENT_ENV_PASS: 'ACME_URL, GH_TOKEN CODE_REPO_URL,ZERNIO_API_KEY', ZERNIO_API_KEY: 'x' })
  assert.deepEqual(added, { ...kept, ACME_URL: left.ACME_URL, GH_TOKEN: 'x', ...own })
})
