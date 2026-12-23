import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { agentCheckPaths } from '../src/agent-user.ts'
import { AgentWorkspaces, localFiles, makeTar, readTar, SAFE_GIT, scriptFiles, type AgentFiles } from '../src/agent-workspaces.ts'
import { ALWAYS_LOADED_CAP } from '../src/always-loaded.ts'
import { brainReader } from '../src/brain.ts'
import { readCatalog } from '../src/catalog.ts'
import { agentToBrain, brainToAgent, visibleDefaults } from '../src/agent-paths.ts'
import { LOCAL_MAIN, Overlay, readOverlay, REMOTE_MAIN } from '../src/overlay.ts'
import { TOO_LARGE_TO_SHOW, Workspaces } from '../src/staging.ts'
import { approveNow } from './approve-now.ts'

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'VM',
  GIT_AUTHOR_EMAIL: 'vm@example.com',
  GIT_COMMITTER_NAME: 'VM',
  GIT_COMMITTER_EMAIL: 'vm@example.com',
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })

function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

/** Every file under `dir` with its content; `.git` left out. */
function tree(dir: string, at = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const path = at ? `${at}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(out, tree(dir, path))
    else out[path] = readFileSync(join(dir, path), 'utf8')
  }
  return out
}

/** The modes that `scripts/setup` gives a company folder, whatever the umask of these tests is. */
const openToAll = (dir: string) => execFileSync('chmod', ['-R', 'u+rwX,go+rX', dir])

const SETTINGS = '{"permissions":{"allow":["Read"]}}'
const skill = (name: string, text: string) => `---\nname: ${name}\ntitle: ${text}\ndescription: ${text}.\n---\n`
const DEFAULTS = {
  'CLAUDE.md': '# Default\n\n@knowledge/guidelines.md\n',
  'knowledge/guidelines.md': '---\ntitle: Guidelines\ndescription: How to act.\n---\n',
  'knowledge/platforms/google.md': '---\ntitle: Google\ndescription: Google Ads.\n---\n',
  'skills/ad-copy/SKILL.md': skill('ad-copy', 'Default ad copy'),
  'skills/charts/SKILL.md': skill('charts', 'Default charts'),
}
const COMPANY = {
  'CLAUDE.md': '# Company\n\n@knowledge/guidelines.md\n',
  'knowledge/company.md': '---\ntitle: Company\ndescription: Who we are.\n---\n',
  'skills/ad-copy/SKILL.md': skill('ad-copy', 'Company ad copy'),
  'skills/own/SKILL.md': skill('own', 'Own skill'),
  'assets/INDEX.md': '# Assets\n',
  'madison.yaml': 'workspace: {}\n',
  'deploy/notes.md': 'hosting\n',
  '.claude/settings.json': '{"permissions":{"allow":["Bash"]}}',
}
/** What the agent sees for the two above. */
const MERGED = {
  'CLAUDE.md': COMPANY['CLAUDE.md'],
  'knowledge/company.md': COMPANY['knowledge/company.md'],
  'knowledge/guidelines.md': DEFAULTS['knowledge/guidelines.md'],
  'knowledge/platforms/google.md': DEFAULTS['knowledge/platforms/google.md'],
  '.claude/skills/ad-copy/SKILL.md': COMPANY['skills/ad-copy/SKILL.md'],
  '.claude/skills/charts/SKILL.md': DEFAULTS['skills/charts/SKILL.md'],
  '.claude/skills/own/SKILL.md': COMPANY['skills/own/SKILL.md'],
  '.claude/settings.json': SETTINGS,
  'assets/INDEX.md': COMPANY['assets/INDEX.md'],
}
/** A checkout with the code and the brain together: code, and skills where the agent reads them. */
const LEGACY = {
  'CLAUDE.md': '# Madison\n',
  'knowledge/a.md': 'a\n',
  'assets/INDEX.md': '# Assets\n',
  '.claude/settings.json': SETTINGS,
  '.claude/skills/own/SKILL.md': skill('own', 'Own skill'),
  'apps/server/src/main.ts': 'code\n',
}

const run = async (script: string, args: string[], input?: Buffer) => runSync(script, args, input)
const runSync = (script: string, args: string[], input?: Buffer) =>
  execFileSync('/bin/sh', ['-c', script, 'sh', ...args], { input: input ?? Buffer.alloc(0), stdio: ['pipe', 'pipe', 'pipe'] })

/** A company repository with an origin, the code's folder with `defaults/`, and the workspaces over them. */
type SetupOptions = {
  split?: boolean
  files?: Record<string, string>
  defaults?: Record<string, string>
  access?: AgentFiles
  remote?: boolean
  onGit?: (args: string[]) => void
}

function setup({
  split = true,
  files = split ? COMPANY : LEGACY,
  defaults = DEFAULTS as Record<string, string>,
  access = localFiles() as AgentFiles,
  remote = true,
  onGit = (_args: string[]) => {},
}: SetupOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'overlay-'))
  const origin = join(root, 'origin.git')
  const company = join(root, 'company')
  const code = join(root, 'code')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: ENV })
  execFileSync('git', ['clone', '-q', origin, company], { env: ENV, stdio: 'ignore' })
  git(company, 'checkout', '-q', '-B', 'main')
  write(company, files)
  git(company, 'add', '.')
  git(company, 'commit', '-q', '-m', 'init')
  git(company, 'push', '-q', 'origin', 'HEAD:main')
  if (!remote) git(company, 'remote', 'remove', 'origin')
  write(code, { '.claude/settings.json': SETTINGS })
  for (const [path, text] of Object.entries(defaults)) write(code, { [`defaults/${path}`]: text })
  const overlay = new Overlay({
    companyDir: company,
    split,
    mainRef: remote ? undefined : LOCAL_MAIN,
    defaultsDir: join(code, 'defaults'),
    codeDir: code,
    liveDir: join(root, 'live'),
  })
  const log: string[] = []
  const priv = new Workspaces(company, join(root, 'private'), {
    log: (m) => log.push(m),
    transcriptsRoot: join(root, 'none'),
    gitConfig: SAFE_GIT,
    overlay,
    exec: async (cwd, args) => (onGit(args), git(cwd, ...args)),
  })
  const ws = new AgentWorkspaces({
    root: join(root, 'agent'),
    private: priv,
    stateDir: join(root, 'base'),
    files: access,
    overlay,
    transcriptsRoot: join(root, 'transcripts'),
    log: (m) => log.push(m),
  })
  /** Another conversation's change, on the origin only. */
  const push = (path: string, text: string | null) => {
    const other = mkdtempSync(join(root, 'other-'))
    execFileSync('git', ['clone', '-q', origin, other], { env: ENV, stdio: 'ignore' })
    if (text === null) rmSync(join(other, path))
    else write(other, { [path]: text })
    git(other, 'add', '-A')
    git(other, 'commit', '-q', '-m', path)
    git(other, 'push', '-q', 'origin', 'HEAD:main')
  }
  return { root, origin, company, code, overlay, priv, ws, log, push, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('the path map goes both ways, and only the brain has a place in the agent folder', () => {
  for (const [brain, agent] of [
    ['CLAUDE.md', 'CLAUDE.md'],
    ['knowledge/a/b.md', 'knowledge/a/b.md'],
    ['assets/x.png', 'assets/x.png'],
    ['skills/x/SKILL.md', '.claude/skills/x/SKILL.md'],
    ['skills', '.claude/skills'],
  ] as const) {
    assert.equal(brainToAgent(brain), agent)
    assert.equal(agentToBrain(agent), brain)
  }
  for (const path of [
    'madison.yaml',
    'mcp-servers.json',
    'deploy/x.md',
    '.claude/settings.json',
    '.claude/skills/x/SKILL.md',
    'skillsx/a',
    'knowledge2',
  ])
    assert.equal(brainToAgent(path), null, path)
  for (const path of ['skills/x/SKILL.md', '.claude/settings.json', 'apps/server/src/main.ts']) assert.equal(agentToBrain(path), null, path)
})

test('a company file hides the default with its path, also when one is a folder and the other a file', () => {
  assert.deepEqual(visibleDefaults(['a.md', 'k/x', 'k/d/e.md'], ['a.md', 'b.md', 'k/x/y.md', 'k/d', 'k/z.md']), ['b.md', 'k/z.md'])
})

test('readOverlay: no company folder and no defaults is today, MADISON_COMPANY_DIR wins over ./company, and a wrong folder stops the start', () => {
  const { root, company, code, cleanup } = setup({ defaults: {} })
  const opts = { codeDir: code, worktreesDir: join(root, 'w') }
  try {
    assert.equal(readOverlay({}, opts), null, 'nothing there')
    assert.equal(readOverlay({ AGENT_CWD: '/somewhere' }, opts), null)
    write(code, { 'defaults/README.md': 'not a brain file\n' })
    assert.equal(readOverlay({}, opts), null, 'defaults/ with nothing for the agent')

    const named = readOverlay({ MADISON_COMPANY_DIR: company, AGENT_CWD: '/ignored' }, opts)!
    assert.deepEqual([named.companyDir, named.split, named.liveDir], [company, true, join(root, 'w-live')])
    assert.equal(readOverlay({ MADISON_COMPANY_DIR: '../company' }, opts)!.companyDir, company, 'relative to the code')
    assert.throws(() => readOverlay({ MADISON_COMPANY_DIR: join(root, 'nope') }, opts), /does not exist/)

    write(code, { 'defaults/CLAUDE.md': '# D\n' })
    const legacy = readOverlay({ AGENT_CWD: company }, opts)!
    assert.deepEqual([legacy.companyDir, legacy.split], [company, false], 'the checkout, in its own layout')

    // A checkout that has the whole set itself: the defaults must not show among its files.
    const own = join(root, 'own')
    write(own, { 'CLAUDE.md': '# Own\n', 'knowledge/INDEX.md': '', 'knowledge/guidelines.md': '' })
    assert.ok(readOverlay({ AGENT_CWD: own }, opts), 'some of it is not the whole set')
    write(own, { '.claude/skills/README.md': '' })
    assert.equal(readOverlay({ AGENT_CWD: own }, opts), null)
    assert.equal(readOverlay({ AGENT_CWD: own, MADISON_COMPANY_DIR: company }, opts)!.companyDir, company, 'a company folder still wins')

    // ./company inside the code's clone, without a repository of its own: git would commit to the clone.
    execFileSync('git', ['init', '-q', code], { env: ENV })
    mkdirSync(join(code, 'company'))
    assert.throws(() => readOverlay({}, opts), /has no settings: there is no .*company\/madison\.yaml/)
    assert.throws(() => readOverlay({ MADISON_COMPANY_CONFIG: ' ' }, opts), /has no settings/)
    assert.throws(
      () => readOverlay({ MADISON_COMPANY_CONFIG: '{}' }, opts),
      /not a git repository of its own/,
      'the settings as JSON do too',
    )
    write(code, { 'company/madison.yaml': '' })
    assert.throws(() => readOverlay({}, opts), /not a git repository of its own/)
    execFileSync('git', ['init', '-q', join(code, 'company')], { env: ENV })
    assert.throws(() => readOverlay({}, opts), /has no branch main with a commit/)
    const local = join(code, 'company')
    git(local, 'checkout', '-q', '-B', 'main')
    git(local, 'add', '.')
    git(local, 'commit', '-q', '-m', 'init')
    assert.equal(readOverlay({}, opts)!.mainRef, LOCAL_MAIN, 'no remote: its own main')
    git(local, 'remote', 'add', 'origin', company)
    assert.throws(() => readOverlay({}, opts), /no origin\/main/, 'a remote is used, never passed over')
    git(local, 'fetch', '-q', 'origin')
    assert.equal(readOverlay({}, opts)!.mainRef, REMOTE_MAIN)
    rmSync(join(code, 'company'), { recursive: true })
    execFileSync('git', ['clone', '-q', company, join(code, 'company')], { env: ENV })
    assert.equal(readOverlay({}, opts)!.companyDir, join(code, 'company'))
  } finally {
    cleanup()
  }
})

for (const [name, access] of [
  ['as this user', localFiles()],
  ['through the agent scripts', scriptFiles(run, runSync)],
] as const) {
  test(`${name}: a chat gets the defaults with the company folder on top, and an edit to a default is published to the company folder`, async () => {
    const { root, origin, company, ws, cleanup } = setup({ access })
    try {
      const dir = ws.ensure('s1')
      assert.deepEqual(tree(dir), MERGED)
      assert.deepEqual(await ws.status('s1'), [], 'untouched defaults are not staged')

      const edited = `${DEFAULTS['skills/charts/SKILL.md']}more\n`
      write(dir, {
        '.claude/skills/charts/SKILL.md': edited,
        '.claude/skills/new/SKILL.md': skill('new', 'New'),
        'knowledge/company.md': 'changed\n',
        '.claude/settings.json': '{}',
      })
      const staged = await ws.status('s1')
      assert.deepEqual(
        staged.map((f) => [f.path, f.status, f.additions, f.deletions]),
        [
          ['.claude/skills/charts/SKILL.md', 'modified', 1, 0],
          ['.claude/skills/new/SKILL.md', 'added', 5, 0],
          ['knowledge/company.md', 'modified', 1, 4],
        ],
        'in the agent paths, an edited default against the default',
      )
      assert.match(staged[0]!.diff, /\+more$/m)
      for (const { path, diff } of staged) {
        assert.ok(diff.startsWith('diff --git ') && diff.includes(path), path)
        assert.equal(diff.match(/^diff --git /gm)!.length, 1, path)
      }

      const result = await approveNow(ws, 's1', null)
      assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
      assert.deepEqual(result.files.sort(), ['.claude/skills/charts/SKILL.md', '.claude/skills/new/SKILL.md', 'knowledge/company.md'])
      assert.equal(git(origin, 'show', 'main:skills/charts/SKILL.md'), edited)
      assert.deepEqual(
        git(origin, 'ls-tree', '-r', '--name-only', 'main').trim().split('\n').sort(),
        [...Object.keys(COMPANY), 'skills/charts/SKILL.md', 'skills/new/SKILL.md'].sort(),
        'no untouched default is copied, nothing lands in .claude/skills',
      )
      assert.equal(git(origin, 'show', 'main:.claude/settings.json'), COMPANY['.claude/settings.json'])
      assert.deepEqual(await ws.status('s1'), [])
      assert.equal(
        readFileSync(join(company, 'skills/charts/SKILL.md'), 'utf8'),
        edited,
        'the company folder has it, for jobs and the menus',
      )
      assert.ok(existsSync(join(root, 'code/defaults/skills/charts/SKILL.md')))
    } finally {
      cleanup()
    }
  })

  test(`${name}: a symlink in the agent folder is refused, and reject puts the merged files back`, async () => {
    const { root, ws, cleanup } = setup({ access })
    try {
      const dir = ws.ensure('s1')
      write(root, { secret: 's\n' })
      symlinkSync(join(root, 'secret'), join(dir, 'knowledge', 'link.md'))
      await assert.rejects(ws.status('s1'), /not a plain file: knowledge\/link\.md/)
      rmSync(join(dir, '.claude/skills'), { recursive: true })
      mkdirSync(join(root, 'elsewhere'))
      write(root, { 'elsewhere/x/SKILL.md': 's\n' })
      symlinkSync(join(root, 'elsewhere'), join(dir, '.claude/skills'))
      await ws.reject('s1')
      assert.deepEqual(tree(dir), MERGED)
      assert.ok(existsSync(join(root, 'elsewhere/x/SKILL.md')), 'the link went, not what it points at')
      write(dir, { '.claude/skills/own/SKILL.md': 'edit\n' })
      assert.deepEqual(await ws.reject('s1'), ['.claude/skills/own/SKILL.md'])
      assert.deepEqual(tree(dir), MERGED)
      await ws.remove('s1')
      assert.equal(existsSync(dir), false)
    } finally {
      cleanup()
    }
  })
}

test('a default that changes reaches the chat and is not staged as a revert; one the chat also edited waits for a discard', async () => {
  const { code, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    write(dir, { 'knowledge/company.md': 'mine\n' })
    write(code, { 'defaults/skills/charts/SKILL.md': 'v2\n', 'defaults/skills/added/SKILL.md': 'added\n' })
    rmSync(join(code, 'defaults/knowledge/platforms/google.md'))
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/company.md'],
    )
    assert.equal(readFileSync(join(dir, '.claude/skills/charts/SKILL.md'), 'utf8'), 'v2\n')
    assert.equal(readFileSync(join(dir, '.claude/skills/added/SKILL.md'), 'utf8'), 'added\n')
    assert.equal(existsSync(join(dir, 'knowledge/platforms/google.md')), false)

    write(dir, { '.claude/skills/charts/SKILL.md': 'my charts\n' })
    write(code, { 'defaults/skills/charts/SKILL.md': 'v3\n' })
    await assert.rejects(ws.status('s1'), /main changed \.claude\/skills\/charts\/SKILL\.md, which this chat also edited/)
    await ws.reject('s1')
    assert.equal(readFileSync(join(dir, '.claude/skills/charts/SKILL.md'), 'utf8'), 'v3\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('a file whose diff is too large to show stays in the list with its name', async () => {
  const { ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    write(dir, { 'knowledge/large.md': 'a line of a large export\n'.repeat(700_000), 'knowledge/small.md': 'one\n' })
    const files = await ws.status('s1')
    assert.deepEqual(
      files.map((f) => [f.path, f.status, f.additions]),
      [
        ['knowledge/large.md', 'added', 700_000],
        ['knowledge/small.md', 'added', 1],
      ],
    )
    assert.equal(files[0]!.diff, TOO_LARGE_TO_SHOW)
    assert.match(files[1]!.diff, /\+one/)
  } finally {
    cleanup()
  }
})

test('a default cannot be deleted; deleting a company file brings its default back', async () => {
  const { code, origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    rmSync(join(dir, '.claude/skills/charts'), { recursive: true })
    assert.deepEqual(await ws.status('s1'), [])
    write(code, { 'defaults/skills/charts/SKILL.md': 'v2\n' })
    assert.deepEqual(await ws.status('s1'), [], 'no conflict with a default the agent removed')
    assert.equal(readFileSync(join(dir, '.claude/skills/charts/SKILL.md'), 'utf8'), 'v2\n')

    rmSync(join(dir, '.claude/skills/charts'), { recursive: true })
    rmSync(join(dir, '.claude/skills/ad-copy'), { recursive: true })
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
    assert.deepEqual(result.files, ['.claude/skills/ad-copy/SKILL.md'])
    assert.equal(git(origin, 'ls-tree', '-r', '--name-only', 'main', 'skills').trim(), 'skills/own/SKILL.md')
    assert.equal(readFileSync(join(dir, '.claude/skills/ad-copy/SKILL.md'), 'utf8'), DEFAULTS['skills/ad-copy/SKILL.md'])
    assert.equal(readFileSync(join(dir, '.claude/skills/charts/SKILL.md'), 'utf8'), 'v2\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('sync brings the company main in under the agent paths and keeps the staged edits', async () => {
  const { ws, push, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    write(dir, { '.claude/skills/own/SKILL.md': 'staged\n' })
    push('skills/charts/SKILL.md', 'company charts\n')
    push('skills/ad-copy/SKILL.md', null)
    push('madison.yaml', 'changed\n')
    await ws.sync('s1')
    assert.deepEqual(tree(dir), {
      ...MERGED,
      '.claude/skills/own/SKILL.md': 'staged\n',
      '.claude/skills/charts/SKILL.md': 'company charts\n',
      '.claude/skills/ad-copy/SKILL.md': DEFAULTS['skills/ad-copy/SKILL.md'],
    })
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['.claude/skills/own/SKILL.md'],
    )
  } finally {
    cleanup()
  }
})

test('a company folder with no remote: learnings go to its own main, and nothing is fetched or pushed', async () => {
  const calls: string[] = []
  const { root, company, ws, cleanup } = setup({ remote: false, onGit: (args) => calls.push(args.join(' ')) })
  const head = () => git(company, 'rev-parse', 'main').trim()
  try {
    const [one, two] = [ws.ensure('s1'), ws.ensure('s2')]
    write(one, { 'knowledge/one.md': 'one\n' })
    write(two, { 'knowledge/two.md': 'two\n' })
    // What the person is working on, not committed, does not stop a learning about another file.
    write(company, { 'madison.yaml': 'being edited\n' })

    const first = await approveNow(ws, 's1', 'staff@example.com')
    assert.equal(first.pushed, true, first.error ?? 'no reason given')
    assert.equal(head(), first.sha)
    assert.equal(readFileSync(join(company, 'knowledge/one.md'), 'utf8'), 'one\n')
    assert.equal(readFileSync(join(company, 'madison.yaml'), 'utf8'), 'being edited\n')

    await ws.sync('s2')
    assert.equal(readFileSync(join(two, 'knowledge/one.md'), 'utf8'), 'one\n', 'the other chat gets it')
    // A commit of the person in between: the learning goes on top.
    git(company, 'commit', '-q', '-am', 'Settings')
    const settings = head()
    const second = await approveNow(ws, 's2', 'staff@example.com')
    assert.equal(second.pushed, true, second.error ?? 'no reason given')
    assert.equal(git(company, 'rev-parse', 'main~1').trim(), settings)

    // The same file, edited in the folder and not committed: the learning stays staged, and the reason is clear.
    await ws.sync('s1')
    write(one, { 'knowledge/two.md': 'from the chat\n' })
    write(company, { 'knowledge/two.md': 'from the person\n' })
    const before = head()
    const refused = await approveNow(ws, 's1', 'staff@example.com')
    assert.deepEqual([refused.sha, refused.pushed], [null, false])
    assert.match(refused.refused!, /changes in knowledge\/two\.md that are not committed/)
    assert.equal(head(), before)
    assert.equal(readFileSync(join(company, 'knowledge/two.md'), 'utf8'), 'from the person\n')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/two.md'],
      'still staged',
    )

    // The person commits that edit, as the reason says. Both changed the same line: nothing is lost, and Discard gets out of it.
    git(company, 'commit', '-q', '-am', 'Mine')
    const mine = head()
    const at = git(join(root, 'private/s1'), 'rev-parse', 'HEAD')
    for (let time = 0; time < 2; time++) {
      const conflict = await approveNow(ws, 's1', null)
      assert.deepEqual([conflict.sha, conflict.pushed], [null, false])
      assert.match(conflict.refused!, /newer knowledge\/two\.md, changed in the same place\. Discard/)
      assert.equal(git(join(root, 'private/s1'), 'rev-parse', 'HEAD'), at)
      assert.deepEqual(
        (await ws.status('s1')).map((f) => f.path),
        ['knowledge/two.md'],
        'still staged',
      )
    }
    assert.equal(head(), mine)
    await ws.reject('s1')
    assert.equal(readFileSync(join(one, 'knowledge/two.md'), 'utf8'), 'from the person\n', 'the chat has the newer text at once')
    write(one, { 'knowledge/two.md': 'from the chat\n', 'knowledge/new.md': 'new\n' })

    git(company, 'checkout', '-q', '-b', 'other')
    assert.match((await approveNow(ws, 's1', null)).refused!, /on the branch other/)
    git(company, 'checkout', '-q', 'main')
    // Git itself refuses, after the rebase on a commit of the person: the change stays staged here too.
    git(company, 'commit', '-q', '--allow-empty', '-m', 'In between')
    write(company, { 'madison.yaml': 'in between\n' })
    git(company, 'commit', '-q', '-am', 'In between, with a file')
    writeFileSync(join(company, '.git/index.lock'), '')
    const locked = await approveNow(ws, 's1', null)
    assert.match(locked.refused ?? '', /Run `git status` there/)
    assert.equal(git(join(root, 'private/s1'), 'rev-parse', 'HEAD').trim(), mine)
    assert.deepEqual(
      (await ws.status('s1')).map((f) => [f.path, f.status]),
      [
        ['knowledge/new.md', 'added'],
        ['knowledge/two.md', 'modified'],
      ],
    )
    rmSync(join(company, '.git/index.lock'))
    const last = await approveNow(ws, 's1', null)
    assert.equal(last.pushed, true, last.error ?? 'no reason given')
    assert.equal(readFileSync(join(company, 'knowledge/two.md'), 'utf8'), 'from the chat\n')
    assert.deepEqual(
      calls.filter((call) => / (fetch|push) /.test(call)),
      [],
    )
    assert.equal(git(company, 'remote'), '')
  } finally {
    cleanup()
  }
})

test('a company folder with no remote: what the person takes out of main does not come back', async () => {
  const { root, company, ws, cleanup } = setup({ remote: false })
  const files = () => git(company, 'ls-tree', '-r', '--name-only', 'main')
  try {
    const dir = ws.ensure('s1')
    write(dir, { 'knowledge/wrong.md': 'wrong\n' })
    assert.equal((await approveNow(ws, 's1', null)).pushed, true)
    // The learning is dropped, and the first commit made again without one of its files.
    git(company, 'reset', '-q', '--hard', 'HEAD~1')
    git(company, 'rm', '-q', 'knowledge/company.md')
    git(company, 'commit', '-q', '--amend', '-m', 'My company')
    write(dir, { 'knowledge/right.md': 'right\n' })
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
    assert.match(files(), /knowledge\/right\.md/)
    assert.doesNotMatch(files(), /knowledge\/(wrong|company)\.md/)
    assert.ok(!existsSync(join(dir, 'knowledge/wrong.md')), 'gone in the chat too')

    // A chat follows a rewritten main also without a publish, and keeps what it has staged.
    write(dir, { 'knowledge/staged.md': 'staged\n' })
    git(company, 'reset', '-q', '--hard', 'HEAD~1')
    await ws.sync('s1')
    assert.ok(!existsSync(join(dir, 'knowledge/right.md')))
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/staged.md'],
    )

    // A file of the person that git ignores is not written over.
    write(company, { '.gitignore': 'knowledge/staged.md\n', 'knowledge/staged.md': 'private\n' })
    assert.match((await approveNow(ws, 's1', null)).refused ?? '', /changes in knowledge\/staged\.md/)
    assert.equal(readFileSync(join(company, 'knowledge/staged.md'), 'utf8'), 'private\n')
    rmSync(join(company, 'knowledge/staged.md'))

    // git cannot commit: the chat keeps its list here too.
    const lock = join(company, '.git/worktrees/s1/index.lock')
    assert.ok(existsSync(dirname(lock)) && root)
    writeFileSync(lock, '')
    const locked = await approveNow(ws, 's1', null)
    assert.ok(locked.refused && !locked.sha, JSON.stringify(locked))
    rmSync(lock)
    assert.equal((await approveNow(ws, 's1', null)).pushed, true)
  } finally {
    cleanup()
  }
})

test('a job publishes under its folder, and its check runs on the merged files', async () => {
  const { origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('job-1')
    write(dir, { 'knowledge/products/x.md': 'see `.claude/skills/charts/SKILL.md`\n', 'knowledge/company.md': 'outside the job folder\n' })
    const seen: string[] = []
    const result = await ws.publish('job-1', {
      paths: ['knowledge/products'],
      subject: (f) => `refresh: ${f.join(', ')}`,
      body: 'b',
      maxLines: 10,
      check: (root, files) => {
        seen.push(...files.map((f) => f.path))
        return existsSync(join(root, '.claude/skills/charts/SKILL.md')) && existsSync(join(root, files[0]!.path))
          ? null
          : 'a named path is missing'
      },
    })
    assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
    assert.deepEqual(seen, ['knowledge/products/x.md'])
    assert.equal(git(origin, 'show', 'main:knowledge/company.md'), COMPANY['knowledge/company.md'])
  } finally {
    cleanup()
  }
})

test('the size cap counts a default that CLAUDE.md imports', async () => {
  const { code, ws, cleanup } = setup()
  try {
    write(code, { 'defaults/knowledge/guidelines.md': 'x'.repeat(ALWAYS_LOADED_CAP - 100) })
    const dir = ws.ensure('s1')
    write(dir, { 'CLAUDE.md': `${COMPANY['CLAUDE.md']}${'y'.repeat(200)}\n` })
    assert.match((await approveNow(ws, 's1', null)).refused ?? '', /over the limit/)
    write(dir, { 'CLAUDE.md': '# Company\n\n@knowledge/guidelines.md\nshort\n' })
    const ok = await approveNow(ws, 's1', null)
    assert.equal(ok.pushed, true, ok.error ?? ok.refused ?? 'no reason given')
  } finally {
    cleanup()
  }
})

test("today's layout: the agent folder is the checkout byte for byte, with only the missing defaults under it", async () => {
  const none = setup({ split: false, defaults: {} })
  try {
    assert.deepEqual(tree(none.ws.ensure('s1')), LEGACY)
    none.overlay.refresh()
    assert.deepEqual(tree(none.overlay.liveDir), LEGACY)
  } finally {
    none.cleanup()
  }
  const { origin, overlay, ws, cleanup } = setup({ split: false })
  try {
    const merged = {
      ...LEGACY,
      'knowledge/guidelines.md': DEFAULTS['knowledge/guidelines.md'],
      'knowledge/platforms/google.md': DEFAULTS['knowledge/platforms/google.md'],
      '.claude/skills/ad-copy/SKILL.md': DEFAULTS['skills/ad-copy/SKILL.md'],
      '.claude/skills/charts/SKILL.md': DEFAULTS['skills/charts/SKILL.md'],
    }
    const dir = ws.ensure('s1')
    assert.deepEqual(tree(dir), merged)
    overlay.refresh()
    assert.deepEqual(tree(overlay.liveDir), merged)
    write(dir, { '.claude/skills/charts/SKILL.md': 'edited\n', 'apps/server/src/main.ts': 'agent edit\n' })
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
    assert.deepEqual(result.files, ['.claude/skills/charts/SKILL.md'])
    assert.equal(git(origin, 'show', 'main:.claude/skills/charts/SKILL.md'), 'edited\n', 'learnings keep their path in this repo')
    assert.equal(git(origin, 'show', 'main:apps/server/src/main.ts'), 'code\n')
  } finally {
    cleanup()
  }
})

test('the live folder follows both roots, with files the agent user can read; the catalog and the brain map read it', () => {
  const { code, company, overlay, cleanup } = setup()
  const umask = process.umask(0o077)
  try {
    const first = overlay.refresh()
    assert.deepEqual(tree(overlay.liveDir), MERGED)
    assert.equal(overlay.refresh(), first, 'nothing changed')
    assert.equal(statSync(join(overlay.liveDir, '.claude/skills/own')).mode & 0o777, 0o755)
    assert.equal(statSync(join(overlay.liveDir, 'CLAUDE.md')).mode & 0o777, 0o644)

    const titles = () =>
      Object.fromEntries(
        readCatalog(overlay.liveDir)
          .references.filter((r) => r.kind === 'skill')
          .map((r) => [r.ref, r.title]),
      )
    assert.deepEqual(titles(), { 'skills/ad-copy': 'Company ad copy', 'skills/charts': 'Default charts', 'skills/own': 'Own skill' })

    git(code, 'init', '-q')
    git(code, 'add', '.')
    git(code, 'commit', '-q', '-m', 'the defaults')
    const brain = brainReader(overlay.liveDir, overlay)
    const subject = (id: string) => brain().nodes.find((n) => n.id === id)?.lastCommit?.subject
    assert.equal(subject('.claude/skills/charts/SKILL.md'), 'the defaults')
    assert.equal(subject('.claude/skills/ad-copy/SKILL.md'), 'init', 'the company file, the company history')
    assert.equal(subject('CLAUDE.md'), 'init')
    const own = () => brain().nodes.flatMap((n) => (n.own ? [n.id] : []))
    assert.ok(own().includes('.claude/skills/charts/SKILL.md'), "one of Madison's own files")
    assert.ok(!own().some((id) => id === 'CLAUDE.md' || id.includes('ad-copy') || id.startsWith('job/')))
    assert.equal(brain().head!.sha, git(company, 'rev-parse', 'HEAD').slice(0, 12))

    rmSync(join(company, 'skills/ad-copy'), { recursive: true })
    rmSync(join(code, 'defaults/skills/charts'), { recursive: true })
    write(company, { 'knowledge/guidelines.md/inside.md': 'a folder where the default is a file\n' })
    // This process makes closed files (the umask above), and a new file that is closed does not show.
    openToAll(company)
    chmodSync(join(company, 'assets/INDEX.md'), 0o755)
    assert.notEqual(overlay.refresh(), first)
    assert.deepEqual(titles(), { 'skills/ad-copy': 'Default ad copy', 'skills/own': 'Own skill' })
    assert.ok(existsSync(join(overlay.liveDir, 'knowledge/guidelines.md/inside.md')))
    assert.equal(statSync(join(overlay.liveDir, 'assets/INDEX.md')).mode & 0o777, 0o755)
    assert.equal(subject('.claude/skills/ad-copy/SKILL.md'), 'the defaults')

    // A new process does not know what is there: the folder is made again, without what does not belong.
    write(overlay.liveDir, { 'knowledge/stray.md': 'x', 'other/stray.md': 'x' })
    const again = new Overlay({
      companyDir: company,
      split: true,
      defaultsDir: join(code, 'defaults'),
      codeDir: code,
      liveDir: overlay.liveDir,
    })
    again.refresh()
    assert.equal(existsSync(join(overlay.liveDir, 'knowledge/stray.md')), false)
    assert.equal(existsSync(join(overlay.liveDir, 'other')), false)
  } finally {
    process.umask(umask)
    cleanup()
  }
})

test('the live folder shows a new file of the company before its first commit, and none that git ignores or that is closed to others', () => {
  const { company, overlay, cleanup } = setup()
  const shown = () => Object.keys(tree(overlay.liveDir)).filter((path) => !(path in MERGED))
  const umask = process.umask(0o022)
  openToAll(company)
  try {
    write(company, {
      '.gitignore': '*.local.md\nprivate/\n',
      'knowledge/new.md': 'x',
      'knowledge/caf\u00e9 "menu".md': 'x',
      'knowledge/passwords.local.md': 'x',
      'knowledge/private/plan.md': 'x',
      'knowledge/closed.md': 'x',
      'knowledge/drafts/plan.md': 'x',
      'notes.md': 'not in the brain',
    })
    chmodSync(join(company, 'knowledge/closed.md'), 0o600)
    chmodSync(join(company, 'knowledge/drafts'), 0o700)
    overlay.refresh()
    assert.deepEqual(shown().sort(), ['knowledge/caf\u00e9 "menu".md', 'knowledge/new.md'])

    // What git tracks shows, whatever its mode: each chat has it from the history too.
    git(company, 'add', '-f', 'knowledge/closed.md', 'knowledge/passwords.local.md')
    overlay.refresh()
    assert.ok(shown().includes('knowledge/closed.md') && shown().includes('knowledge/passwords.local.md'))
    git(company, 'rm', '-q', '--cached', 'knowledge/closed.md', 'knowledge/passwords.local.md')
    overlay.refresh()
    assert.deepEqual(
      shown().sort(),
      ['knowledge/caf\u00e9 "menu".md', 'knowledge/new.md'],
      'and it goes when git does not track it any more',
    )

    // A tracked file does not show through a link in the place of its folder.
    const plans = join(company, 'knowledge/plans')
    write(company, { 'knowledge/plans/2026/a.md': 'x', 'outside/2026/a.md': 'outside' })
    git(company, 'add', 'knowledge/plans')
    overlay.refresh()
    assert.ok(shown().includes('knowledge/plans/2026/a.md'))
    // Nor does it stop the others when a file, or a link that leads nowhere, is there now.
    for (const replace of [
      () => symlinkSync(join(company, 'outside'), plans),
      () => symlinkSync('plans', plans),
      () => writeFileSync(plans, 'x'),
    ]) {
      rmSync(plans, { recursive: true })
      replace()
      overlay.refresh()
      assert.ok(shown().includes('knowledge/new.md') && !shown().some((path) => path.startsWith('knowledge/plans/')))
    }

    // A new file that has a tracked name in the other form of its letter shows when the tracked one is gone.
    write(company, { 'knowledge/re\u0301sume\u0301.md': 'old' })
    git(company, 'add', 'knowledge')
    rmSync(join(company, 'knowledge/re\u0301sume\u0301.md'))
    write(company, { 'knowledge/r\u00e9sum\u00e9.md': 'new' })
    overlay.refresh()
    assert.equal(readFileSync(join(overlay.liveDir, 'knowledge/r\u00e9sum\u00e9.md'), 'utf8'), 'new')
  } finally {
    process.umask(umask)
    cleanup()
  }
})

test('the service uses these workspaces with an overlay, also without an agent user, and checks the company repository', async () => {
  const { SessionManager } = await import('../src/agent.ts')
  const { Store } = await import('../src/store.ts')
  const { root, company, overlay, cleanup } = setup()
  try {
    const cfg = {
      agentCwd: overlay.liveDir,
      worktreesDir: join(root, 'w'),
      dataDir: join(root, 'd'),
      mcp: { servers: {} },
      agentUser: null,
      overlay,
    }
    const manager = new SessionManager(new Store(':memory:'), cfg as never, () => {})
    assert.ok(manager.workspaces instanceof AgentWorkspaces)
    assert.deepEqual(tree(manager.workspaces.ensure('s1')), MERGED)
    const paths = agentCheckPaths({ ...cfg, agentUser: { claudeExecutable: '/x' } } as never, '/e/env')
    assert.equal(paths.checkout, company)
    assert.equal(paths.cwd, overlay.liveDir, 'the login check runs where the CLI runs')
    assert.equal(paths.readable[0], join(overlay.liveDir, 'CLAUDE.md'))
  } finally {
    cleanup()
  }
})

test('makeTar writes what readTar and the tar program read, long names and modes included', () => {
  const root = mkdtempSync(join(tmpdir(), 'make-tar-'))
  try {
    const long = `knowledge/${'é'.repeat(80)}/${'f'.repeat(90)}.md`
    const files = [
      { path: 'a.sh', mode: 0o755, data: Buffer.from('x'.repeat(512)) },
      { path: long, mode: 0o644, data: Buffer.from('long\n') },
      { path: 'empty', mode: 0o644, data: Buffer.alloc(0) },
    ]
    assert.deepEqual(
      readTar(makeTar(files), 'any').map(({ type, ...f }) => f),
      files,
    )
    execFileSync('/usr/bin/tar', ['-x', '-f', '-', '-C', root], { input: makeTar(files) })
    assert.deepEqual(tree(root), { 'a.sh': 'x'.repeat(512), [long]: 'long\n', empty: '' })
    assert.equal(statSync(join(root, 'a.sh')).mode & 0o100, 0o100)
    execFileSync('/usr/bin/tar', ['-x', '-f', '-', '-C', root], { input: makeTar([]) })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an edited default that the chat takes back is off the list', async () => {
  const { ws, cleanup } = setup({ files: { 'knowledge/company.md': 'c\n', 'madison.yaml': 'w: 1\n' } })
  try {
    const dir = ws.ensure('s1')
    write(dir, { 'CLAUDE.md': 'mine\n' })
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['CLAUDE.md'],
    )
    write(dir, { 'CLAUDE.md': DEFAULTS['CLAUDE.md'] })
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('a commit left in the private worktree is shown as edits, and the copy of the agent keeps them', async () => {
  for (const split of [true, false]) {
    const { origin, priv, ws, cleanup } = setup({ split })
    try {
      const dir = ws.ensure('s1')
      write(dir, { 'knowledge/new.md': 'new\n' })
      await ws.status('s1')
      git(priv.dir('s1'), 'add', '.')
      git(priv.dir('s1'), 'commit', '-q', '-m', 'left')
      write(dir, { 'knowledge/more.md': 'more\n' })
      for (let i = 0; i < 2; i++)
        assert.deepEqual(
          (await ws.status('s1')).map((f) => f.path),
          ['knowledge/more.md', 'knowledge/new.md'],
        )
      assert.equal(readFileSync(join(dir, 'knowledge/new.md'), 'utf8'), 'new\n')
      const result = await approveNow(ws, 's1', null)
      assert.equal(result.pushed, true, result.refused ?? 'not pushed')
      assert.equal(git(origin, 'show', 'main:knowledge/new.md'), 'new\n')
      assert.deepEqual(await ws.status('s1'), [])
    } finally {
      cleanup()
    }
  }
})

test('the copy of the agent keeps its edits when main is rewritten between the list and the publish', async () => {
  for (const split of [true, false]) {
    const { root, origin, company, push, ws, cleanup } = setup({ split })
    try {
      push('knowledge/b.md', 'b\n')
      git(company, 'fetch', '-q')
      const dir = ws.ensure('s1')
      write(dir, { 'knowledge/new.md': 'new\n', 'CLAUDE.md': 'mine\n' })
      const { version } = await ws.stagedSet('s1')
      const other = join(root, 'rewriter')
      execFileSync('git', ['clone', '-q', origin, other], { env: ENV, stdio: 'ignore' })
      write(other, { 'knowledge/b.md': 'b again\n' })
      git(other, 'commit', '-q', '-a', '--amend', '-m', 'amended')
      git(other, 'push', '-q', '-f', 'origin', 'HEAD:main')
      assert.equal((await ws.approve('s1', { userEmail: null, seen: version })).pushed, false)
      assert.equal(readFileSync(join(dir, 'knowledge/new.md'), 'utf8'), 'new\n')
      assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), 'mine\n')
      const paths = (await ws.status('s1')).map((f) => f.path)
      for (const path of ['knowledge/new.md', 'CLAUDE.md']) assert.ok(paths.includes(path), paths.join())
    } finally {
      cleanup()
    }
  }
})

test('a discard keeps what the next turn writes while the remote answers, and brings the chat to main', async () => {
  for (const split of [true, false]) {
    let next: (() => void) | null = null
    const { push, ws, cleanup } = setup({
      split,
      onGit: (args) => {
        if (!args.includes('fetch')) return
        next?.()
        next = null
      },
    })
    try {
      const dir = ws.ensure('s1')
      write(dir, { 'CLAUDE.md': 'mine\n' })
      assert.equal((await ws.status('s1')).length, 1)
      push('knowledge/b.md', 'from main\n')
      next = () => write(dir, { 'knowledge/next.md': 'next\n' })
      assert.deepEqual(await ws.reject('s1'), ['CLAUDE.md'])
      assert.equal(next, null)
      assert.equal(readFileSync(join(dir, 'knowledge/next.md'), 'utf8'), 'next\n')
      assert.equal(readFileSync(join(dir, 'knowledge/b.md'), 'utf8'), 'from main\n')
      assert.deepEqual(
        (await ws.status('s1')).map((f) => f.path),
        ['knowledge/next.md'],
      )
    } finally {
      cleanup()
    }
  }
})

test('the copy of the agent keeps its edits when a read stops while a left commit becomes edits', async () => {
  for (const at of ['update-ref', 'reset']) {
    let stop = false
    const { priv, ws, cleanup } = setup({
      onGit: (args) => {
        if (!stop || !args.includes(at)) return
        stop = false
        throw new Error('stopped')
      },
    })
    try {
      const dir = ws.ensure('s1')
      write(dir, { 'knowledge/new.md': 'new\n' })
      await ws.status('s1')
      git(priv.dir('s1'), 'add', '.')
      git(priv.dir('s1'), 'commit', '-q', '-m', 'left')
      stop = true
      await assert.rejects(ws.status('s1'), /stopped/)
      for (let i = 0; i < 2; i++)
        assert.deepEqual(
          (await ws.status('s1')).map((f) => f.path),
          ['knowledge/new.md'],
        )
      assert.equal(readFileSync(join(dir, 'knowledge/new.md'), 'utf8'), 'new\n')
    } finally {
      cleanup()
    }
  }
})

test('a skill that main moved into defaults/ while a chat edited it is a conflict, never a commit to defaults/', async () => {
  const path = '.claude/skills/own/SKILL.md'
  const { root, origin, ws, cleanup } = setup({ split: false, files: { ...LEGACY, [path]: skill('own', 'Own skill').repeat(5) } })
  try {
    const dir = ws.ensure('s1')
    write(dir, { [path]: `${skill('own', 'Own skill').repeat(5)}learned\n` })
    const other = join(root, 'mover')
    execFileSync('git', ['clone', '-q', origin, other], { env: ENV, stdio: 'ignore' })
    mkdirSync(join(other, 'defaults/skills/own'), { recursive: true })
    git(other, 'mv', path, 'defaults/skills/own/SKILL.md')
    git(other, 'commit', '-q', '-m', 'move')
    git(other, 'push', '-q', 'origin', 'HEAD:main')
    const main = git(origin, 'rev-parse', 'main')
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, false)
    assert.match(result.refused!, /has a newer .*SKILL\.md, changed in the same place/)
    assert.equal(git(origin, 'rev-parse', 'main'), main)
  } finally {
    cleanup()
  }
})

test('a chat from another company folder never publishes to the old one, and works again after a discard', async () => {
  const a = setup()
  const b = setup({ files: { ...COMPANY, 'knowledge/company.md': 'the other company\n' } })
  try {
    const dir = a.ws.ensure('s1')
    write(dir, { 'knowledge/new.md': 'learned\n' })
    await a.ws.status('s1')
    // The same folders of the service, with the setting changed to the other company folder.
    const log: string[] = []
    const priv = new Workspaces(b.company, join(a.root, 'private'), {
      log: (m) => log.push(m),
      gitConfig: SAFE_GIT,
      overlay: b.overlay,
      exec: async (cwd, args) => git(cwd, ...args),
    })
    const ws = new AgentWorkspaces({
      root: join(a.root, 'agent'),
      private: priv,
      stateDir: join(a.root, 'base'),
      files: localFiles(),
      overlay: b.overlay,
      transcriptsRoot: join(a.root, 't'),
    })
    const before = [git(a.origin, 'rev-parse', 'main'), git(b.origin, 'rev-parse', 'main')]
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, false)
    assert.match(result.refused ?? '', /^Madison could not read the files of this chat/)
    assert.deepEqual([git(a.origin, 'rev-parse', 'main'), git(b.origin, 'rev-parse', 'main')], before)
    assert.equal(readFileSync(join(dir, 'knowledge/new.md'), 'utf8'), 'learned\n', 'the edit is still there')
    assert.match(log.join('\n'), /belongs to another repository, moved to/)
    await ws.reject('s1')
    assert.deepEqual(tree(dir), { ...MERGED, 'knowledge/company.md': 'the other company\n' })
  } finally {
    a.cleanup()
    b.cleanup()
  }
})

test('without an agent user, a git worktree from before the overlay is moved aside with its edits', async () => {
  const { root, company, ws, log, cleanup } = setup()
  try {
    const old = new Workspaces(company, join(root, 'agent'), { transcriptsRoot: join(root, 't') }).ensure('s1')
    write(old, { 'knowledge/company.md': 'staged before\n' })
    assert.deepEqual(tree(ws.ensure('s1')), MERGED)
    const aside = readdirSync(join(root, 'agent')).find((name) => name.startsWith('s1.replaced-'))!
    assert.equal(readFileSync(join(root, 'agent', aside, 'knowledge/company.md'), 'utf8'), 'staged before\n')
    assert.match(log.join('\n'), /with any edits it had/)
    await ws.remove('s1')
    assert.deepEqual(readdirSync(join(root, 'agent')), [], 'removing the chat removes that too')
  } finally {
    cleanup()
  }
})

test('git settings that convert line endings do not turn an untouched default into an edit', async () => {
  const { company, origin, ws, cleanup } = setup({ files: { ...COMPANY, 'knowledge/.gitattributes': '*.md text eol=crlf\n' } })
  try {
    git(company, 'config', 'core.autocrlf', 'true')
    const dir = ws.ensure('s1')
    assert.equal(readFileSync(join(dir, 'knowledge/guidelines.md'), 'utf8'), DEFAULTS['knowledge/guidelines.md'])
    write(dir, { 'knowledge/new.md': 'new\n' })
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
    assert.deepEqual(result.files, ['knowledge/new.md'])
    assert.equal(git(origin, 'ls-tree', '--name-only', 'main', 'knowledge/guidelines.md'), '')
  } finally {
    cleanup()
  }
})

test('a symlink in the company repository is left out of the agent folder and stays in the repository', async () => {
  const { company, origin, ws, cleanup } = setup()
  try {
    symlinkSync('company.md', join(company, 'knowledge/link.md'))
    git(company, 'add', '.')
    git(company, 'commit', '-q', '-m', 'link')
    git(company, 'push', '-q', 'origin', 'HEAD:main')
    const dir = ws.ensure('s1')
    assert.deepEqual(tree(dir), MERGED)
    write(dir, { 'knowledge/new.md': 'new\n' })
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? result.refused ?? 'no reason given')
    assert.deepEqual(result.files, ['knowledge/new.md'])
    assert.match(git(origin, 'ls-tree', 'main', 'knowledge/link.md'), /^120000/)
  } finally {
    cleanup()
  }
})

test('a default that changes while a chat is published is not staged as a revert afterwards', async () => {
  let onRead = () => {}
  const files = localFiles()
  const { code, ws, cleanup } = setup({
    access: {
      ...files,
      read: async (...args) => {
        const out = await files.read(...args)
        onRead()
        return out
      },
    },
  })
  try {
    const dir = ws.ensure('s1')
    write(dir, { 'knowledge/new.md': 'new\n' })
    onRead = () => write(code, { 'defaults/skills/charts/SKILL.md': 'v2\n' })
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/new.md'],
    )
    onRead = () => write(code, { 'defaults/skills/charts/SKILL.md': 'v3\n' })
    assert.deepEqual((await approveNow(ws, 's1', null)).files, ['knowledge/new.md'])
    assert.equal(readFileSync(join(dir, '.claude/skills/charts/SKILL.md'), 'utf8'), 'v3\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('the live folder opens again for the agent user after the startup check closed it', () => {
  const { overlay, cleanup } = setup()
  try {
    overlay.refresh()
    chmodSync(overlay.liveDir, 0o750)
    overlay.refresh()
    assert.equal(statSync(overlay.liveDir).mode & 0o777, 0o755)
  } finally {
    cleanup()
  }
})

test('names git would quote are listed, published, discarded and held to the job limits like any other', async () => {
  const { origin, ws, push, cleanup } = setup()
  try {
    push('knowledge/año.md', 'old\n')
    const dir = ws.ensure('s1')
    await ws.sync('s1')
    write(dir, { 'knowledge/campaña "x".md': 'new\n', 'knowledge/año.md': 'changed\n' })
    const names = ['knowledge/año.md', 'knowledge/campaña "x".md']
    assert.deepEqual((await ws.status('s1')).map((f) => f.path).sort(), names)
    assert.deepEqual((await ws.reject('s1')).sort(), names)
    assert.equal(readFileSync(join(dir, 'knowledge/año.md'), 'utf8'), 'old\n')
    write(dir, { 'knowledge/campaña "x".md': 'new\n' })
    const approved = await approveNow(ws, 's1', null)
    assert.deepEqual([approved.pushed, approved.files], [true, [names[1]]])
    assert.equal(git(origin, 'show', `main:${names[1]}`), 'new\n')

    const request = { paths: ['knowledge'], subject: () => 's', body: 'b', maxLines: 10 }
    const job = ws.ensure('job-1')
    await ws.sync('job-1')
    rmSync(join(job, 'knowledge/año.md'))
    write(job, { 'knowledge/ok.md': 'ok\n' })
    assert.match((await ws.publish('job-1', request)).refused ?? '', /año\.md was deleted/)
    const big = ws.ensure('job-2')
    await ws.sync('job-2')
    write(big, { 'knowledge/ñ.md': 'line\n'.repeat(50) })
    assert.match((await ws.publish('job-2', request)).refused ?? '', /50 changed lines/)
  } finally {
    cleanup()
  }
})

test('an edit the agent took back does not return when that default changes', async () => {
  const { code, ws, cleanup } = setup()
  try {
    const path = '.claude/skills/charts/SKILL.md'
    const dir = ws.ensure('s1')
    write(dir, { [path]: 'edit\n' })
    assert.equal((await ws.status('s1')).length, 1)
    write(dir, { [path]: DEFAULTS['skills/charts/SKILL.md'] })
    write(code, { 'defaults/skills/charts/SKILL.md': 'v2\n' })
    assert.deepEqual(await ws.status('s1'), [])
    assert.equal(readFileSync(join(dir, path), 'utf8'), 'v2\n')
  } finally {
    cleanup()
  }
})

test('a company symlink where a default is: the agent gets the default, and the link stays until the agent edits it', async () => {
  const { company, origin, ws, cleanup } = setup()
  try {
    const before = ws.ensure('old')
    symlinkSync('company.md', join(company, 'knowledge/guidelines.md'))
    git(company, 'add', '.')
    git(company, 'commit', '-q', '-m', 'link')
    git(company, 'push', '-q', 'origin', 'HEAD:main')
    await ws.sync('old')
    for (const [id, dir] of [
      ['old', before],
      ['new', ws.ensure('new')],
    ] as const) {
      assert.deepEqual(tree(dir), MERGED)
      assert.deepEqual(await ws.status(id), [])
    }
    write(before, { 'knowledge/other.md': 'x\n' })
    assert.deepEqual((await approveNow(ws, 'old', null)).files, ['knowledge/other.md'])
    assert.match(git(origin, 'ls-tree', 'main', 'knowledge/guidelines.md'), /^120000/)
    write(before, { 'knowledge/guidelines.md': 'edited\n' })
    assert.deepEqual((await approveNow(ws, 'old', null)).files, ['knowledge/guidelines.md'])
    assert.equal(git(origin, 'show', 'main:knowledge/guidelines.md'), 'edited\n')
  } finally {
    cleanup()
  }
})

test('a job never writes through a symlinked folder of the company repository', async () => {
  const { root, company, ws, cleanup } = setup()
  try {
    write(root, { 'outside/products/keep.md': 'keep\n' })
    rmSync(join(company, 'knowledge'), { recursive: true })
    symlinkSync(join(root, 'outside'), join(company, 'knowledge'))
    git(company, 'add', '-A')
    git(company, 'commit', '-q', '-m', 'link')
    git(company, 'push', '-q', 'origin', 'HEAD:main')
    const dir = ws.ensure('job-1')
    write(dir, { 'knowledge/products/x.md': 'x\n' })
    const result = await ws.publish('job-1', { paths: ['knowledge/products'], subject: () => 's', body: 'b', maxLines: 10 })
    assert.match(result.refused ?? '', /knowledge is a symlink/)
    assert.deepEqual(tree(join(root, 'outside')), { 'products/keep.md': 'keep\n' })
  } finally {
    cleanup()
  }
})

test('a default that changes during a sync does not overwrite the chat edit of it', async () => {
  let onFetch = () => {}
  const { code, ws, log, cleanup } = setup({ onGit: (args) => args.includes('fetch') && onFetch() })
  try {
    const path = '.claude/skills/charts/SKILL.md'
    const dir = ws.ensure('s1')
    write(dir, { [path]: 'my edit\n' })
    onFetch = () => write(code, { 'defaults/skills/charts/SKILL.md': 'v2\n' })
    await ws.sync('s1')
    assert.equal(readFileSync(join(dir, path), 'utf8'), 'my edit\n')
    assert.match(log.join('\n'), /not refreshed: main changed .*charts.*also edited/)
    await ws.reject('s1')
    assert.equal(readFileSync(join(dir, path), 'utf8'), 'v2\n')
  } finally {
    cleanup()
  }
})
