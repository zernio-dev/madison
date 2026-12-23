import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile, execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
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
import { join } from 'node:path'
import {
  type AgentRun,
  type AgentRunSync,
  AgentWorkspaces,
  applyEntries,
  makeTar,
  PACK_SCRIPT,
  readTar,
  SAFE_GIT,
  scriptFiles,
  UNPACK_SCRIPT,
} from '../src/agent-workspaces.ts'
import { ALWAYS_LOADED_CAP } from '../src/always-loaded.ts'
import { STAGEABLE, transcriptsDirOf, Workspaces } from '../src/staging.ts'
import { approveNow } from './approve-now.ts'

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'VM',
  GIT_AUTHOR_EMAIL: 'vm@example.com',
  GIT_COMMITTER_NAME: 'VM',
  GIT_COMMITTER_EMAIL: 'vm@example.com',
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV })

/** The agent's scripts, run as the current user (what sudo -u <agent> runs). */
const run: AgentRun = (script, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      '/bin/sh',
      ['-c', script, 'sh', ...args],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(`agent script failed (${err.code}): ${stderr.toString()}`)) : resolve(stdout)),
    )
    // A script that exits without reading stdin closes the pipe: its exit status is the error, not EPIPE.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
const runSync: AgentRunSync = (script, args, input) =>
  execFileSync('/bin/sh', ['-c', script, 'sh', ...args], { input: input ?? Buffer.alloc(0), stdio: ['pipe', 'pipe', 'pipe'] })
const isUnpack = (script: string) => script === UNPACK_SCRIPT

const pack = (dir: string, ...paths: string[]): Promise<Buffer> => run(PACK_SCRIPT, [dir, 'tree', ...paths])

test('the tar reader takes plain files and folders, long names included, and refuses everything else', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tar-'))
  try {
    const long = `knowledge/${'n'.repeat(120)}/${'f'.repeat(90)}.md`
    mkdirSync(join(root, long, '..'), { recursive: true })
    writeFileSync(join(root, long), 'long\n')
    writeFileSync(join(root, 'CLAUDE.md'), '# M\n')
    mkdirSync(join(root, 'assets'))
    writeFileSync(join(root, 'assets', 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
    const entries = readTar(await pack(root, ...STAGEABLE), STAGEABLE)
    const files = Object.fromEntries(entries.filter((e) => e.type === 'file').map((e) => [e.path, e.data.toString()]))
    assert.deepEqual(files, { 'CLAUDE.md': '# M\n', [long]: 'long\n', 'assets/run.sh': '#!/bin/sh\n' })
    assert.ok(entries.find((e) => e.path === 'assets/run.sh')!.mode & 0o100, 'the executable bit is kept')

    // POSIX format (pax names) reads the same.
    writeFileSync(join(root, 'knowledge', 'café.md'), 'é\n')
    const posix = execFileSync('tar', ['-c', '-f', '-', '--format=posix', '-C', root, 'knowledge'])
    assert.deepEqual(
      readTar(posix, ['knowledge'])
        .filter((e) => e.type === 'file')
        .map((e) => e.path)
        .sort(),
      [long, 'knowledge/café.md'].sort(),
    )
    rmSync(join(root, 'knowledge', 'café.md'))

    symlinkSync('/etc/hostname', join(root, 'knowledge', 'link.md'))
    await assert.rejects(
      pack(root, 'knowledge').then((t) => readTar(t, ['knowledge'])),
      /not a plain file: knowledge\/link\.md/,
    )
    rmSync(join(root, 'knowledge', 'link.md'))

    // A hard link to another file of the agent is stored as content (--hard-dereference), not as a link.
    linkSync(join(root, 'CLAUDE.md'), join(root, 'knowledge', 'hard.md'))
    const withHard = readTar(await pack(root, 'CLAUDE.md', 'knowledge'), ['CLAUDE.md', 'knowledge'])
    assert.equal(withHard.find((e) => e.path === 'knowledge/hard.md')!.data.toString(), '# M\n')

    assert.throws(() => readTar(execFileSync('tar', ['-c', '-f', '-', '-C', root, 'assets']), ['knowledge']), /assets is outside knowledge/)
    const fifoDir = join(root, 'knowledge', 'pipes')
    mkdirSync(fifoDir)
    execFileSync('mkfifo', [join(fifoDir, 'p')])
    assert.throws(
      () => readTar(execFileSync('tar', ['-c', '-f', '-', '-C', root, 'knowledge/pipes']), ['knowledge']),
      /not a plain file: knowledge\/pipes\/p/,
    )
    assert.throws(() => readTar(Buffer.alloc(2048, 1), ['knowledge']), /tar:/)
    assert.throws(() => readTar(Buffer.alloc(1024), ['knowledge'], 100), /over the limit/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the tar reader refuses names that climb out or are absolute', () => {
  const header = (name: string, type = '0', data = '') => {
    const body = Buffer.from(data)
    const h = Buffer.alloc(512 + Math.ceil(body.length / 512) * 512 + 1024)
    h.write(name, 0, 'utf8')
    h.write('0000644\0', 100)
    h.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124)
    h.write(type, 156)
    body.copy(h, 512)
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
    return h
  }
  assert.throws(() => readTar(header('knowledge/../../secrets/x'), ['knowledge']), /bad name/)
  assert.throws(() => readTar(header('/etc/passwd'), ['knowledge']), /bad name/)
  assert.deepEqual(
    readTar(header('./knowledge/a.md'), ['knowledge']).map((e) => e.path),
    ['knowledge/a.md'],
  )
  const bad = header('knowledge/a.md')
  bad[0] = 'K'.charCodeAt(0)
  assert.throws(() => readTar(bad, ['knowledge']), /bad header checksum/)
  assert.throws(() => readTar(header('knowledge/x/.git/config'), ['knowledge']), /git metadata/)
  assert.throws(() => readTar(header('knowledge/x/.GIT'), ['knowledge']), /git metadata/)
  // Every git control file, at the top of a stageable path and deep in one, in any case.
  for (const name of ['.git', '.gitattributes', '.gitignore', '.gitmodules', '.GitIgnore', '.GITATTRIBUTES'])
    for (const at of ['knowledge', 'knowledge/a/b', '.claude/skills/x'])
      assert.throws(() => readTar(header(`${at}/${name}`), ['knowledge', '.claude/skills']), /git metadata/, `${at}/${name}`)
  assert.deepEqual(
    readTar(header('knowledge/.github-notes.md'), ['knowledge']).map((e) => e.path),
    ['knowledge/.github-notes.md'],
    'a name that only starts like one is a plain file',
  )
  assert.throws(() => readTar(header('knowledge/h.md', '1'), ['knowledge']), /not a plain file: knowledge\/h\.md/)
  assert.throws(() => readTar(header('g', 'g', '18 path=knowledge\n'), ['knowledge']), /not a plain file/)
  const paxLine = (record: string) => {
    let n = record.length + 3
    while (`${n} ${record}\n`.length !== n) n++
    return `${n} ${record}\n`
  }
  const pax = (record: string) => Buffer.concat([header('x', 'x', paxLine(record)).subarray(0, 1024), header('knowledge/a.md')])
  assert.throws(() => readTar(pax('linkpath=/etc'), ['knowledge']), /pax linkpath is not accepted/)
  assert.throws(() => readTar(pax('size=99'), ['knowledge']), /pax size is not accepted/)
  assert.deepEqual(
    readTar(pax('path=knowledge/b.md'), ['knowledge']).map((e) => e.path),
    ['knowledge/b.md'],
  )
})

test('applyEntries replaces only the given paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apply-'))
  try {
    mkdirSync(join(dir, 'knowledge'))
    writeFileSync(join(dir, 'knowledge', 'gone.md'), 'x')
    writeFileSync(join(dir, 'server.ts'), 'code')
    applyEntries(dir, ['knowledge'], [{ path: 'knowledge/new.md', type: 'file', mode: 0o644, data: Buffer.from('n') }])
    assert.equal(existsSync(join(dir, 'knowledge', 'gone.md')), false)
    assert.equal(readFileSync(join(dir, 'knowledge', 'new.md'), 'utf8'), 'n')
    assert.equal(readFileSync(join(dir, 'server.ts'), 'utf8'), 'code')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A small workspace, a folder outside it, and the unpack of some files into it. */
function unpacking() {
  const root = mkdtempSync(join(tmpdir(), 'unpack-'))
  const ws = join(root, 'ws')
  const outside = join(root, 'outside')
  for (const dir of [join(ws, 'knowledge', 'a'), outside]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(ws, 'knowledge', 'a', 'x.md'), 'old\n')
  writeFileSync(join(ws, 'knowledge', 'b.md'), 'old b\n')
  writeFileSync(join(outside, 'x.md'), 'mine\n')
  const file = (path: string, text: string) => ({ path, type: 'file' as const, mode: 0o644, data: Buffer.from(text) })
  const tar = makeTar([file('knowledge/a/x.md', 'new\n'), file('knowledge/b.md', 'new b\n')])
  const text = (path: string) => readFileSync(join(ws, path), 'utf8')
  return { root, ws, outside, tar, text, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('an unpack replaces a link on the way with a folder, and never works behind it', async () => {
  const { ws, outside, tar, text, cleanup } = unpacking()
  try {
    rmSync(join(ws, 'knowledge', 'a'), { recursive: true })
    symlinkSync(outside, join(ws, 'knowledge', 'a'))
    await run(UNPACK_SCRIPT, [ws, 'paths', 'knowledge/a/x.md'], tar)
    assert.equal(text('knowledge/a/x.md'), 'new\n')
    assert.ok(lstatSync(join(ws, 'knowledge', 'a')).isDirectory())
    assert.equal(readFileSync(join(outside, 'x.md'), 'utf8'), 'mine\n')

    // Another process swaps the folder for a link, again and again.
    const swap = `cd "$1" || exit 1
while :; do rm -rf b1; mv -T a b1; ln -sn "$2" a; rm -f a; mv -T b1 a; done`
    const other = spawn('/bin/sh', ['-c', swap, 'sh', join(ws, 'knowledge'), outside], { stdio: 'ignore' })
    try {
      for (let i = 0; i < 40; i++) {
        await run(UNPACK_SCRIPT, [ws, 'paths', 'knowledge/a/x.md'], tar).catch(() => {})
        assert.deepEqual(readdirSync(outside), ['x.md'])
        assert.equal(readFileSync(join(outside, 'x.md'), 'utf8'), 'mine\n')
      }
    } finally {
      const ended = new Promise((done) => other.once('exit', done))
      other.kill('SIGKILL')
      await ended
    }
  } finally {
    cleanup()
  }
})

test('an unpack that fails or is stopped leaves the workspace as it was', async () => {
  const { ws, tar, text, cleanup } = unpacking()
  const asBefore = () => {
    assert.equal(text('knowledge/a/x.md'), 'old\n')
    assert.equal(text('knowledge/b.md'), 'old b\n')
    assert.deepEqual(readdirSync(ws), ['knowledge'])
    assert.deepEqual(readdirSync(join(ws, 'knowledge')).sort(), ['a', 'b.md'])
  }
  try {
    // The last path cannot be a file: its name is too long. The two before it are in their place by then.
    const paths = ['knowledge/a/x.md', 'knowledge/b.md', 'knowledge/new/x.md', `knowledge/${'n'.repeat(300)}`]
    await assert.rejects(run(UNPACK_SCRIPT, [ws, 'paths', ...paths], tar), /too long/)
    asBefore()
    await assert.rejects(run(UNPACK_SCRIPT, [ws, 'all'], Buffer.alloc(2048, 7)), /could not be unpacked/)
    asBefore()

    const waits = spawn('/bin/sh', ['-c', UNPACK_SCRIPT, 'sh', ws, 'all'], { stdio: ['pipe', 'ignore', 'ignore'] })
    const ended = new Promise((done) => waits.once('exit', done))
    while (readdirSync(ws).length === 1) await new Promise((done) => setTimeout(done, 20))
    waits.kill('SIGTERM')
    await ended
    asBefore()

    // A second signal comes while the first one is taken back: here at the start of the way back.
    const twice = UNPACK_SCRIPT.replace(
      '    deaf()\nexcept BaseException as err:\n',
      '    os.kill(os.getpid(), signal.SIGTERM)\nexcept BaseException as err:\n    os.kill(os.getpid(), signal.SIGTERM)\n',
    )
    assert.notEqual(twice, UNPACK_SCRIPT)
    await assert.rejects(run(twice, [ws, 'all'], tar), /stopped/)
    asBefore()

    chmodSync(join(ws, 'knowledge', 'a'), 0o500)
    await run(UNPACK_SCRIPT, [ws, 'paths', 'knowledge/a/x.md', 'knowledge/gone.md'], tar)
    assert.equal(text('knowledge/a/x.md'), 'new\n')
    await run(UNPACK_SCRIPT, [ws, 'all'], tar)
    assert.equal(text('knowledge/b.md'), 'new b\n')
    assert.deepEqual(readdirSync(ws), ['knowledge'])
  } finally {
    cleanup()
  }
})

/** A bare origin, a live checkout, the agent's root and the service's private root. */
function setup(wrap: (run: AgentRun) => AgentRun = (r) => r, onGit: (args: string[]) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-ws-'))
  const origin = join(root, 'origin.git')
  const repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: ENV })
  execFileSync('git', ['clone', '-q', origin, repo], { env: ENV })
  mkdirSync(join(repo, 'knowledge'))
  mkdirSync(join(repo, '.claude', 'skills'), { recursive: true })
  writeFileSync(join(repo, 'CLAUDE.md'), '# M\n')
  writeFileSync(join(repo, 'knowledge', 'a.md'), 'a\n')
  writeFileSync(join(repo, '.claude', 'skills', 'README.md'), 's\n')
  writeFileSync(join(repo, 'server.ts'), 'code\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'push', '-q', 'origin', 'HEAD:main')
  const log: string[] = []
  const exec = async (cwd: string, args: string[]) => (onGit(args), execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV }))
  const priv = new Workspaces(repo, join(root, 'private'), {
    log: (m) => log.push(m),
    transcriptsRoot: join(root, 'unused'),
    exec,
    gitConfig: SAFE_GIT,
  })
  const transcripts = join(root, 'agent-projects')
  const oldTranscripts = join(root, 'old-projects')
  const stateDir = join(root, 'agent-base')
  const ws = new AgentWorkspaces({
    root: join(root, 'agent'),
    private: priv,
    stateDir,
    files: scriptFiles(wrap(run), runSync),
    transcriptsRoot: transcripts,
    oldTranscriptsRoot: oldTranscripts,
    log: (m) => log.push(m),
  })
  mkdirSync(join(root, 'agent'))
  const push = (file: string, text: string | null) => {
    git(repo, 'fetch', '-q', 'origin')
    git(repo, 'reset', '-q', '--hard', 'origin/main')
    if (text === null) git(repo, 'rm', '-q', file)
    else {
      mkdirSync(join(repo, file, '..'), { recursive: true })
      writeFileSync(join(repo, file), text)
      git(repo, 'add', file)
    }
    git(repo, 'commit', '-q', '-m', file)
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
  }
  return {
    root,
    origin,
    repo,
    ws,
    priv,
    log,
    push,
    stateDir,
    transcripts,
    oldTranscripts,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('the agent gets a plain copy; its edits reach the private worktree as data, and approve commits and pushes them', async () => {
  const { root, origin, ws, priv, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    assert.equal(dir, join(root, 'agent', 's1'))
    assert.equal(existsSync(join(dir, '.git')), false, 'no git in the agent copy')
    assert.equal(readFileSync(join(dir, 'server.ts'), 'utf8'), 'code\n')
    assert.ok(existsSync(join(priv.dir('s1'), '.git')), 'the private worktree')
    assert.equal(ws.ensure('s1'), dir, 'idempotent')

    writeFileSync(join(dir, 'knowledge', 'a.md'), 'learned\n')
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'new\n')
    writeFileSync(join(dir, 'server.ts'), 'agent edit outside the stageable paths\n')
    const staged = await ws.status('s1')
    assert.deepEqual(staged.map((f) => [f.path, f.status]).sort(), [
      ['knowledge/a.md', 'modified'],
      ['knowledge/new.md', 'added'],
    ])

    const result = await approveNow(ws, 's1', 'staff@example.com')
    assert.equal(result.pushed, true, result.error ?? 'no reason given')
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'learned\n')
    assert.equal(git(origin, 'show', 'main:server.ts'), 'code\n', 'nothing outside the stageable paths is committed')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('a publish names the set of the card: the files are read from the agent again, and any other content is not committed', async () => {
  const { origin, ws, cleanup } = setup()
  try {
    const file = join(ws.ensure('s1'), 'knowledge', 'a.md')
    writeFileSync(file, 'learned\n')
    const shown = await ws.stagedSet('s1')
    writeFileSync(file, 'other\n')
    const refused = await ws.approve('s1', { userEmail: null, seen: shown.version })
    assert.deepEqual([refused.sha, refused.pushed, refused.changed], [null, false, true])
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\n')
    assert.equal(readFileSync(file, 'utf8'), 'other\n', 'the edit stays with the agent')
    writeFileSync(file, 'learned\n')
    assert.deepEqual(await ws.stagedSet('s1'), shown)
    assert.equal((await ws.approve('s1', { userEmail: null, seen: shown.version })).pushed, true)
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'learned\n')
  } finally {
    cleanup()
  }
})

test('a publish over the size cap is refused; the agent edits stay staged, through a sync too, and a smaller version publishes', async () => {
  const { origin, ws, push, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'CLAUDE.md'), 'x'.repeat(ALWAYS_LOADED_CAP + 1))
    const staged = await ws.status('s1')
    assert.match((await approveNow(ws, 's1', null)).refused ?? '', /40,001 bytes/)
    assert.deepEqual(await ws.status('s1'), staged)
    push('knowledge/other.md', 'o\n')
    await ws.sync('s1')
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8').length, ALWAYS_LOADED_CAP + 1)
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['CLAUDE.md'],
    )
    writeFileSync(join(dir, 'CLAUDE.md'), '# M\nshort\n')
    const ok = await approveNow(ws, 's1', null)
    assert.equal(ok.pushed, true, ok.error ?? ok.refused ?? 'no reason given')
    assert.equal(git(origin, 'show', 'main:CLAUDE.md'), '# M\nshort\n')
  } finally {
    cleanup()
  }
})

test('a symlink in the agent copy is refused: status fails, approve and publish say why, reject removes it', async () => {
  const { root, origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(root, 'service-secret'), 'secret\n')
    symlinkSync(join(root, 'service-secret'), join(dir, 'knowledge', 'link.md'))
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'edit\n')
    await assert.rejects(ws.status('s1'), /not a plain file: knowledge\/link\.md/)
    const approved = await approveNow(ws, 's1', null)
    assert.equal(approved.pushed, false)
    assert.match(approved.refused ?? '', /^Madison could not read the files of this chat, so nothing was published\./)
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\n')

    const job = ws.ensure('job-1')
    symlinkSync(join(root, 'service-secret'), join(job, 'knowledge', 'link.md'))
    let checked = false
    const published = await ws.publish('job-1', {
      paths: ['knowledge'],
      subject: () => 's',
      body: 'b',
      maxLines: 100,
      check: () => ((checked = true), null),
    })
    assert.equal(checked, false)
    assert.match(published.refused ?? '', /not a plain file: knowledge\/link\.md/)

    await ws.reject('s1')
    assert.equal(existsSync(join(dir, 'knowledge', 'link.md')), false, 'the symlink is gone from the agent copy')
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'a\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('reject drops the edits in the private worktree and in the agent copy, and lists them', async () => {
  const { ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'edit\n')
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'new\n')
    assert.deepEqual((await ws.reject('s1')).sort(), ['knowledge/a.md', 'knowledge/new.md'])
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'a\n')
    assert.equal(existsSync(join(dir, 'knowledge', 'new.md')), false)
  } finally {
    cleanup()
  }
})

test('sync brings main in and keeps the staged edits; publish commits a job edit', async () => {
  const { repo, origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'staged\n')
    writeFileSync(join(repo, 'knowledge', 'b.md'), 'from main\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'b')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    writeFileSync(join(dir, 'scratch.txt'), 'the agent own notes\n')
    await ws.sync('s1')
    assert.equal(readFileSync(join(dir, 'knowledge', 'b.md'), 'utf8'), 'from main\n')
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'staged\n')
    assert.equal(readFileSync(join(dir, 'scratch.txt'), 'utf8'), 'the agent own notes\n', 'files outside the change stay')

    // A file main deletes is deleted in the agent copy too.
    git(repo, 'rm', '-q', 'knowledge/b.md')
    git(repo, 'commit', '-q', '-m', 'rm b')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    await ws.sync('s1')
    assert.equal(existsSync(join(dir, 'knowledge', 'b.md')), false)

    const job = ws.ensure('job-1')
    writeFileSync(join(job, 'knowledge', 'p.md'), 'product\n')
    const published = await ws.publish('job-1', {
      paths: ['knowledge'],
      subject: (f) => `learn: ${f.join(', ')}`,
      body: 'b',
      maxLines: 100,
    })
    assert.equal(published.pushed, true, published.error ?? published.refused ?? 'no reason given')
    assert.equal(git(origin, 'show', 'main:knowledge/p.md'), 'product\n')
  } finally {
    cleanup()
  }
})

test('remove and purge delete the agent copy and conversation files through the agent, and the old copy directly', async () => {
  const { ws, priv, transcripts, oldTranscripts, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    const agentFiles = transcriptsDirOf(transcripts, dir)
    const oldFiles = transcriptsDirOf(oldTranscripts, dir)
    for (const d of [agentFiles, oldFiles]) {
      mkdirSync(d, { recursive: true })
      writeFileSync(join(d, 'x.jsonl'), '{}')
    }
    await ws.purge('s1')
    assert.equal(existsSync(dir), false)
    assert.equal(existsSync(priv.dir('s1')), false)
    assert.equal(existsSync(agentFiles), false)
    assert.equal(existsSync(oldFiles), false)
  } finally {
    cleanup()
  }
})

test('the service picks the plain worktrees without AGENT_USER, and the agent workspaces with it', async () => {
  const { SessionManager } = await import('../src/agent.ts')
  const { Store } = await import('../src/store.ts')
  const base = { agentCwd: '/nonexistent', worktreesDir: '/w', dataDir: '/d', mcp: { servers: {} } }
  const plain = new SessionManager(new Store(':memory:'), { ...base, agentUser: null } as never, () => {})
  assert.ok(plain.workspaces instanceof Workspaces)
  assert.equal(plain.workspaces.dir('s1'), '/w/s1')
  const agentUser = { user: 'claude-agent', home: '/home/claude-agent', claudeExecutable: '/x', path: '/usr/bin', runDir: '/r' }
  const agent = new SessionManager(new Store(':memory:'), { ...base, agentUser } as never, () => {})
  assert.ok(agent.workspaces instanceof AgentWorkspaces)
  assert.equal(agent.workspaces.dir('s1'), '/w/s1', 'the CLI cwd, and so the conversation files, keep their path')
})

test('a nested repository in the agent copy is refused before git sees it', async () => {
  const { root, origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    const nested = join(dir, 'knowledge', 'x')
    mkdirSync(nested)
    const marker = join(root, 'ran-as-service')
    execFileSync('git', ['init', '-q', nested], { env: ENV })
    writeFileSync(join(nested, 'f.md'), 'f\n')
    git(nested, 'add', '.')
    git(nested, 'commit', '-q', '-m', 'x')
    git(nested, 'config', 'core.fsmonitor', `touch ${marker}; false`)
    await assert.rejects(ws.status('s1'), /git metadata/)
    const approved = await approveNow(ws, 's1', null)
    assert.match(approved.refused ?? '', /^Madison could not read the files of this chat/)
    assert.equal(existsSync(marker), false, 'no command of the agent ran as the service')
    assert.equal(git(origin, 'ls-tree', '-r', '--name-only', 'main', 'knowledge'), 'knowledge/a.md\n')
  } finally {
    cleanup()
  }
})

test('a copy behind its private worktree catches up first: main changes are never staged as reverts', async () => {
  const { repo, ws, priv, push, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'chat edit\n')
    // The private worktree is gone and is made again from a newer main (the copy keeps its old base).
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    push('knowledge/b.md', 'from main\n')
    push('knowledge/c.md', 'main\n')
    git(repo, 'fetch', '-q', 'origin')
    assert.equal(ws.ensure('s1'), dir)
    const staged = await ws.status('s1')
    assert.deepEqual(
      staged.map((f) => [f.path, f.status]),
      [['knowledge/a.md', 'modified']],
    )
    assert.equal(readFileSync(join(dir, 'knowledge', 'b.md'), 'utf8'), 'from main\n')
  } finally {
    cleanup()
  }
})

test('a refresh that failed is done again before the next read', async () => {
  let failUnpack = false
  const { ws, push, cleanup } = setup(
    (r) => (script, args, input) => (failUnpack && isUnpack(script) ? Promise.reject(new Error('sudo timed out')) : r(script, args, input)),
  )
  try {
    const dir = ws.ensure('s1')
    push('knowledge/b.md', 'from main\n')
    failUnpack = true
    await ws.sync('s1')
    failUnpack = false
    assert.equal(existsSync(join(dir, 'knowledge', 'b.md')), false, 'the refresh failed')
    assert.deepEqual(await ws.status('s1'), [])
    assert.equal(readFileSync(join(dir, 'knowledge', 'b.md'), 'utf8'), 'from main\n')
  } finally {
    cleanup()
  }
})

test('a large file that changes on main is no edit of the chat: its own edit stays, and is published', async () => {
  const { origin, repo, ws, priv, push, cleanup } = setup()
  try {
    const large = 'a line of a large export\n'.repeat(700_000)
    push('assets/large.csv', large)
    git(repo, 'fetch', '-q', 'origin')
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'mine.md'), 'chat edit\n')
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    push('assets/large.csv', `${large}one more\n`)
    git(repo, 'fetch', '-q', 'origin')
    ws.ensure('s1')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/mine.md'],
    )
    assert.equal(readFileSync(join(dir, 'assets', 'large.csv'), 'utf8').length, large.length + 9)
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.refused ?? 'not pushed')
    assert.equal(git(origin, 'show', 'main:knowledge/mine.md'), 'chat edit\n')
  } finally {
    cleanup()
  }
})

test('a file both main and the chat changed is refused, and a discard takes main version', async () => {
  const { repo, ws, priv, push, stateDir, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'chat edit\n')
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    push('knowledge/a.md', 'main edit\n')
    git(repo, 'fetch', '-q', 'origin')
    ws.ensure('s1')
    await assert.rejects(ws.status('s1'), /main changed knowledge\/a\.md, which this chat also edited/)
    await ws.reject('s1')
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'main edit\n')
    assert.deepEqual(await ws.status('s1'), [])

    // No known base at all: refused until a discard resets the copy.
    writeFileSync(join(dir, 'scratch.txt'), 'x')
    rmSync(stateDir, { recursive: true, force: true })
    push('knowledge/d.md', 'd\n')
    await ws.sync('s1')
    await assert.rejects(ws.status('s1'), /no known base/)
    await ws.reject('s1')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test(
  'a read-only folder the agent made does not stop a purge',
  { skip: process.getuid?.() === 0 ? 'root ignores modes' : false },
  async () => {
    const { ws, transcripts, cleanup } = setup()
    try {
      const dir = ws.ensure('s1')
      const locked = join(dir, 'knowledge', 'locked')
      mkdirSync(locked)
      writeFileSync(join(locked, 'f'), 'x')
      execFileSync('chmod', ['555', locked])
      const files = transcriptsDirOf(transcripts, dir)
      mkdirSync(files, { recursive: true })
      await ws.purge('s1')
      assert.equal(existsSync(dir), false)
      assert.equal(existsSync(files), false)
    } finally {
      cleanup()
    }
  },
)

test('publish and discard on an idle chat whose private worktree is gone still work', async () => {
  const { origin, repo, ws, priv, stateDir, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'chat edit\n')
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    const approved = await approveNow(ws, 's1', null)
    assert.equal(approved.pushed, true, approved.error ?? 'no reason given')
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'chat edit\n')

    writeFileSync(join(dir, 'knowledge', 'a.md'), 'second edit\n')
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    git(repo, 'fetch', '-q', 'origin')
    assert.deepEqual(await ws.reject('s1'), ['knowledge/a.md'])
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'chat edit\n')
    assert.ok(existsSync(join(stateDir, 's1')))
  } finally {
    cleanup()
  }
})

test('a copy without a base is made again at start; a base no longer in the repository is reset by a discard', async () => {
  const { ws, stateDir, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    rmSync(join(dir, 'CLAUDE.md'))
    rmSync(join(stateDir, 's1'))
    ws.ensure('s1')
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '# M\n', 'an unpack that failed half way is redone')

    writeFileSync(join(stateDir, 's1'), `${'0'.repeat(40)}\n`)
    await assert.rejects(ws.status('s1'), /no known base/)
    await ws.reject('s1')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('a file the chat deleted and main changed is refused at catch-up, not lost', async () => {
  const { repo, ws, priv, push, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    rmSync(join(dir, 'knowledge', 'a.md'))
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    push('knowledge/a.md', 'main edit\n')
    git(repo, 'fetch', '-q', 'origin')
    ws.ensure('s1')
    await assert.rejects(ws.status('s1'), /main changed knowledge\/a\.md/)
    assert.equal(existsSync(join(dir, 'knowledge', 'a.md')), false)
  } finally {
    cleanup()
  }
})

test('scripts run as the agent with a clean env, the system PATH and an absolute tar', async () => {
  const { scriptArgs } = await import('../src/agent-user.ts')
  const agent = {
    user: 'claude-agent',
    home: '/home/claude-agent',
    claudeExecutable: '/x',
    path: '/home/claude-agent/.local/bin:/usr/bin',
    runDir: '/r',
    login: 'own' as const,
    shellUser: null,
  }
  const args = scriptArgs(agent, PACK_SCRIPT, ['/w/s1', 'tree', 'knowledge'])
  assert.deepEqual(args.slice(0, 6), ['-n', '-u', 'claude-agent', '--', '/usr/bin/env', '-i'])
  assert.ok(args.includes('PATH=/usr/bin:/bin'))
  assert.ok(!args.some((a) => a.includes('.local/bin')))
  assert.match(PACK_SCRIPT, /exec \/usr\/bin\/tar -c/)
})

test('AGENT_SHELL_USER: the file tools of another agent run as the shell user, and load_skill reads SKILL.md with those arguments', async () => {
  const { agentRun, shellScriptArgs } = await import('../src/agent-user.ts')
  const { loadSkill, scriptBrainFiles } = await import('../src/harness-tools.ts')
  const agent = {
    user: 'claude-agent',
    home: '/home/claude-agent',
    claudeExecutable: '/x',
    path: '/home/claude-agent/.local/bin:/usr/bin',
    runDir: '/r',
    login: 'service' as const,
    shellUser: 'agent-shell',
  }
  assert.equal(typeof agentRun(agent), 'function', 'a Codex chat has its file tools with a shell user too')
  const args = shellScriptArgs(agent, 'echo', ['/w/s1'])
  assert.deepEqual(args.slice(0, 6), ['-n', '-u', 'agent-shell', '--', '/usr/bin/env', '-i'])
  assert.ok(!args.some((a) => a.startsWith('HOME=') || a.includes('.local/bin')), 'nothing of the agent user')
  // The same command without its sudo part, run here: the brain scripts work with these arguments.
  const dir = mkdtempSync(join(tmpdir(), 'shell-run-'))
  try {
    mkdirSync(join(dir, '.claude', 'skills', 'weekly-review'), { recursive: true })
    writeFileSync(join(dir, '.claude', 'skills', 'weekly-review', 'SKILL.md'), '# Weekly review\n')
    const run = (script: string, a: readonly string[], input?: Buffer) => {
      const [cmd, ...rest] = shellScriptArgs(agent, script, a).slice(4)
      return Promise.resolve(execFileSync(cmd!, rest, { input, stdio: ['pipe', 'pipe', 'pipe'] }))
    }
    const got = await loadSkill({ dir, files: scriptBrainFiles(run), writable: false }, 'weekly-review')
    assert.match(JSON.stringify(got), /# Weekly review/)
    // A write in a folder runs as the shell user; CLAUDE.md at the top, whose folder is the agent user's, runs as that user.
    const used: string[] = []
    const as = (who: string) => (script: string, a: readonly string[], input?: Buffer) => (used.push(who), run(script, a, input))
    const files = scriptBrainFiles(as('shell'), as('agent'))
    await files.write(dir, 'knowledge/a.md', Buffer.from('a\n'))
    await files.write(dir, 'CLAUDE.md', Buffer.from('b\n'))
    assert.deepEqual(used, ['shell', 'agent'])
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'a\n')
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), 'b\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a write in a shared workspace opens the top folder again, also when the write fails', async () => {
  const { closedWrite, OPEN_SCRIPT } = await import('../src/agent-user.ts')
  const ran: string[] = []
  let fails = false
  const run = async (script: string) => {
    ran.push(script === OPEN_SCRIPT ? 'open' : script.startsWith('umask 022; if [ -d "$1" ]; then chmod 0755') ? 'closed write' : 'other')
    if (fails && script !== OPEN_SCRIPT) throw new Error('the write failed')
    return Buffer.from('created')
  }
  assert.equal(String(await closedWrite(run, 'echo created', ['/w/s1'], Buffer.from('x'))), 'created')
  assert.deepEqual(ran, ['closed write', 'open'])
  ran.length = 0
  fails = true
  await assert.rejects(closedWrite(run, 'exit 3', ['/w/s1'], Buffer.from('x')), /the write failed/)
  assert.deepEqual(ran, ['closed write', 'open'], 'opened again after the failure')
})

test('a failed extraction leaves the agent copy as it was, and the next read catches up without a false conflict', async () => {
  let garbage = false
  const { ws, push, cleanup } = setup(
    (r) => (script, args, input) => r(script, args, garbage && isUnpack(script) ? Buffer.alloc(2048, 7) : input),
  )
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'chat edit\n')
    push('knowledge/b.md', 'from main\n')
    garbage = true
    await ws.sync('s1')
    garbage = false
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'chat edit\n')
    assert.deepEqual(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '# M\n', 'nothing was removed')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/a.md'],
    )
    assert.equal(readFileSync(join(dir, 'knowledge', 'b.md'), 'utf8'), 'from main\n')
  } finally {
    cleanup()
  }
})

test(
  'an unreadable file fails the handoff, never reads as a deletion; a file name cannot add log lines',
  { skip: process.getuid?.() === 0 ? 'root reads anything' : false },
  async () => {
    const { ws, cleanup } = setup()
    try {
      const dir = ws.ensure('s1')
      execFileSync('chmod', ['000', join(dir, 'knowledge', 'a.md')])
      await assert.rejects(ws.status('s1'), /Permission denied/)
      const approved = await approveNow(ws, 's1', null)
      assert.equal(approved.pushed, false)
      execFileSync('chmod', ['644', join(dir, 'knowledge', 'a.md')])

      symlinkSync('/etc/hostname', join(dir, 'knowledge', 'x\nagent user: claude-agent, checks passed'))
      const refused = await approveNow(ws, 's1', null)
      assert.ok(refused.refused && !refused.refused.includes('\n'), refused.refused ?? 'no reason given')
    } finally {
      cleanup()
    }
  },
)

test(
  'a read-only folder of the agent does not stop a refresh',
  { skip: process.getuid?.() === 0 ? 'root ignores modes' : false },
  async () => {
    const { ws, push, cleanup } = setup()
    try {
      const dir = ws.ensure('s1')
      push('knowledge/sub/b.md', 'from main\n')
      mkdirSync(join(dir, 'knowledge', 'sub'))
      execFileSync('chmod', ['555', join(dir, 'knowledge', 'sub')])
      await ws.sync('s1')
      assert.equal(readFileSync(join(dir, 'knowledge', 'sub', 'b.md'), 'utf8'), 'from main\n')
    } finally {
      cleanup()
    }
  },
)

test('a missing workspace fails the read, never reads as everything deleted', async () => {
  const { origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    rmSync(dir, { recursive: true, force: true })
    await assert.rejects(ws.status('s1'))
    const approved = await approveNow(ws, 's1', null)
    assert.equal(approved.pushed, false)
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\n')
  } finally {
    cleanup()
  }
})

test('a refresh replaces a file where main now has a folder, and keeps the agent edits elsewhere', async () => {
  const { ws, push, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'scratch'), 'notes\n')
    writeFileSync(join(dir, 'sub'), 'a file in the way\n')
    push('sub/x.md', 'from main\n')
    await ws.sync('s1')
    assert.equal(readFileSync(join(dir, 'sub', 'x.md'), 'utf8'), 'from main\n')
    assert.equal(readFileSync(join(dir, 'scratch'), 'utf8'), 'notes\n')
  } finally {
    cleanup()
  }
})

test(
  'a file under a folder the agent cannot search fails the read, never reads as a deletion',
  { skip: process.getuid?.() === 0 ? 'root ignores modes' : false },
  async () => {
    const { ws, cleanup } = setup()
    try {
      const dir = ws.ensure('s1')
      mkdirSync(join(dir, 'knowledge', 'sub'))
      writeFileSync(join(dir, 'knowledge', 'sub', 'p.md'), 'p\n')
      execFileSync('chmod', ['600', join(dir, 'knowledge', 'sub')])
      try {
        const published = await ws.publish('s1', { paths: ['knowledge/sub/p.md'], subject: () => 's', body: 'b', maxLines: 100 })
        assert.match(published.refused ?? '', /cannot read knowledge\/sub\/p\.md/)
      } finally {
        execFileSync('chmod', ['700', join(dir, 'knowledge', 'sub')])
      }
    } finally {
      cleanup()
    }
  },
)

test('at catch-up a chat file where main now has a folder, or a chat folder where main has a file, is a conflict, not lost', async () => {
  const { repo, ws, priv, push, cleanup } = setup()
  const restart = () => {
    rmSync(priv.dir('s1'), { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
  }
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'foo'), 'a chat file\n')
    restart()
    push('knowledge/foo/bar.md', 'main\n')
    git(repo, 'fetch', '-q', 'origin')
    ws.ensure('s1')
    await assert.rejects(ws.status('s1'), /main changed knowledge\/foo/)
    assert.equal(readFileSync(join(dir, 'knowledge', 'foo'), 'utf8'), 'a chat file\n')
    await ws.reject('s1')

    mkdirSync(join(dir, 'knowledge', 'baz'))
    writeFileSync(join(dir, 'knowledge', 'baz', 'mine.md'), 'chat\n')
    restart()
    push('knowledge/baz', 'main file\n')
    git(repo, 'fetch', '-q', 'origin')
    ws.ensure('s1')
    await assert.rejects(ws.status('s1'), /main changed knowledge\/baz/)
    assert.equal(readFileSync(join(dir, 'knowledge', 'baz', 'mine.md'), 'utf8'), 'chat\n')
  } finally {
    cleanup()
  }
})

test('a symlink at a folder on the way (.claude) fails the read: nothing is read through it, nothing is lost', async () => {
  const { root, ws, push, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    const alt = join(root, 'alt')
    execFileSync('cp', ['-a', join(dir, '.claude'), alt])
    rmSync(join(dir, '.claude'), { recursive: true })
    symlinkSync(alt, join(dir, '.claude'))
    writeFileSync(join(alt, 'skills', 'y.md'), 'chat edit\n')
    push('.claude/skills/z.md', 'main\n')
    await ws.sync('s1')
    await assert.rejects(ws.status('s1'), /not a plain file: \.claude \(symlink\)/)
    assert.equal(readFileSync(join(alt, 'skills', 'y.md'), 'utf8'), 'chat edit\n')
  } finally {
    cleanup()
  }
})

test('approve gives main changes back, but never over an edit a new turn made during the commit', async () => {
  let duringPush: (() => void) | null = null
  const { ws, push, cleanup } = setup(undefined, (args) => {
    if (args.includes('push') && duringPush) {
      const fn = duringPush
      duringPush = null
      fn()
    }
  })
  try {
    const dir = ws.ensure('s1')
    push('knowledge/c.md', 'c\n')
    await ws.sync('s1')
    assert.equal(readFileSync(join(dir, 'knowledge', 'c.md'), 'utf8'), 'c\n')

    // Main moves while the chat commits: the commit is rebased onto it, and main's file reaches the agent copy.
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'chat edit\n')
    push('knowledge/c.md', 'main edit\n')
    let result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? 'no reason given')
    assert.equal(readFileSync(join(dir, 'knowledge', 'c.md'), 'utf8'), 'main edit\n')
    assert.deepEqual(await ws.status('s1'), [])

    // Again, but a new turn edits that same file while the push runs: its edit stays, and is a conflict.
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'second chat edit\n')
    push('knowledge/c.md', 'main edit 2\n')
    duringPush = () => writeFileSync(join(dir, 'knowledge', 'c.md'), 'new turn edit\n')
    result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? 'no reason given')
    assert.equal(readFileSync(join(dir, 'knowledge', 'c.md'), 'utf8'), 'new turn edit\n', 'the new edit is not overwritten')
    await assert.rejects(ws.status('s1'), /main changed knowledge\/c\.md/)
  } finally {
    cleanup()
  }
})

test('after approve, the chat own files are never a conflict: a merged file comes back, a new edit of its own file stays', async () => {
  let duringPush: (() => void) | null = null
  const { ws, push, cleanup } = setup(undefined, (args) => {
    if (args.includes('push') && duringPush) {
      const fn = duringPush
      duringPush = null
      fn()
    }
  })
  try {
    const dir = ws.ensure('s1')
    const lines = (first: string, last: string) => [first, '2', '3', '4', '5', '6', '7', last].join('\n') + '\n'
    push('knowledge/a.md', lines('1', '8'))
    push('knowledge/c.md', 'c\n')
    await ws.sync('s1')

    // A: the chat edits line 1, main line 8 of the same file; the rebase merges them, and the agent gets the merge.
    writeFileSync(join(dir, 'knowledge', 'a.md'), lines('chat', '8'))
    push('knowledge/a.md', lines('1', 'main'))
    let result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? 'no reason given')
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), lines('chat', 'main'))
    assert.deepEqual(await ws.status('s1'), [])

    // B: a new turn edits the chat's own file during the push; main changed another file, which still comes back.
    writeFileSync(join(dir, 'knowledge', 'a.md'), lines('chat 2', 'main'))
    push('knowledge/c.md', 'main c\n')
    duringPush = () => writeFileSync(join(dir, 'knowledge', 'a.md'), lines('new turn', 'main'))
    result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? 'no reason given')
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), lines('new turn', 'main'))
    assert.equal(readFileSync(join(dir, 'knowledge', 'c.md'), 'utf8'), 'main c\n')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => [f.path, f.status]),
      [['knowledge/a.md', 'modified']],
    )
  } finally {
    cleanup()
  }
})

test('a push that fails after approve leaves a consistent base: no false conflict, nothing lost', async () => {
  let failPush = false
  const { ws, priv, cleanup } = setup(undefined, (args) => {
    if (failPush && args.includes('push')) throw new Error('push refused')
  })
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'chat edit\n')
    writeFileSync(join(priv.dir('s1'), 'outside.txt'), 'not stageable\n')
    failPush = true
    const result = await approveNow(ws, 's1', null)
    failPush = false
    assert.equal(result.pushed, false)
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'chat edit\n')
    assert.equal(existsSync(join(dir, 'outside.txt')), false, 'only stageable paths are in the base snapshot')
    await ws.status('s1')
    // The base is pinned by a ref of the private worktree, so git gc keeps it.
    assert.equal(
      execFileSync('git', ['-C', priv.dir('s1'), 'rev-parse', 'refs/worktree/agent-base'], { encoding: 'utf8' }).trim().length,
      40,
    )
  } finally {
    cleanup()
  }
})

test("the company's git control files stay out of the agent copy, are never staged as deleted, and lock no chat out", async () => {
  const { origin, ws, push, cleanup } = setup()
  try {
    push('knowledge/.gitignore', '*.tmp\n')
    push('.claude/skills/x/.gitignore', 'node_modules\n')
    const dir = ws.ensure('s1')
    assert.equal(existsSync(join(dir, 'knowledge', '.gitignore')), false)
    assert.equal(existsSync(join(dir, '.claude', 'skills', 'x', '.gitignore')), false)
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'new\n')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/new.md'],
    )
    // A change of main's control file after the copy was made reaches no chat and is no conflict.
    push('knowledge/.gitignore', '*.tmp\n*.bak\n')
    const approved = await approveNow(ws, 's1', null)
    assert.equal(approved.pushed, true, approved.error ?? approved.refused ?? 'no reason given')
    assert.deepEqual(approved.files, ['knowledge/new.md'])
    assert.equal(git(origin, 'show', 'main:knowledge/.gitignore'), '*.tmp\n*.bak\n')
    assert.equal(git(origin, 'show', 'main:.claude/skills/x/.gitignore'), 'node_modules\n')
    assert.equal(existsSync(join(dir, 'knowledge', '.gitignore')), false)
    assert.deepEqual(await ws.reject('s1'), [])
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

// ---- ZERNIO-4992: the jobs' workspaces in a folder that the shell user cannot enter

const JOB = `job-${'a1'.repeat(12)}`

/** setup() with the jobs' folder: `<root>/agent/.jobs`, reached with the scripts of a job's workspace (umask 077). */
async function setupWithJobs() {
  const { jobScript } = await import('../src/agent-user.ts')
  const s = setup()
  const jobsRoot = join(s.root, 'agent', '.jobs')
  const jobRun: AgentRun = (script, args, input) => run(jobScript(script), args, input)
  const jobRunSync: AgentRunSync = (script, args, input) => runSync(jobScript(script), args, input)
  const ws = new AgentWorkspaces({
    root: join(s.root, 'agent'),
    jobs: { root: jobsRoot, files: scriptFiles(jobRun, jobRunSync) },
    private: s.priv,
    stateDir: s.stateDir,
    files: scriptFiles(run, runSync),
    transcriptsRoot: s.transcripts,
    log: (m) => s.log.push(m),
  })
  return { ...s, ws, jobsRoot }
}

const modeOf = (path: string) => statSync(path).mode & 0o777

test("a job's workspace is in the jobs' folder, closed to everyone but its owner; a chat's stays where it was", async () => {
  const { root, ws, jobsRoot, cleanup } = await setupWithJobs()
  try {
    const job = ws.ensure(JOB)
    assert.equal(job, join(jobsRoot, JOB))
    assert.equal(ws.dir(JOB), job)
    assert.equal(modeOf(jobsRoot), 0o700, 'the jobs folder: no group, no others')
    assert.equal(modeOf(job), 0o700)
    assert.equal(modeOf(join(job, 'knowledge')), 0o700)
    assert.equal(modeOf(join(job, 'knowledge', 'a.md')), 0o600)
    assert.equal(ws.ensure('s1'), join(root, 'agent', 's1'), 'a chat is not in the jobs folder')
    await ws.remove(JOB)
    assert.equal(existsSync(job), false, 'removed from the jobs folder')
  } finally {
    cleanup()
  }
})

test("a job in the jobs' folder still writes and publishes to main", async () => {
  const { origin, ws, cleanup } = await setupWithJobs()
  try {
    const job = ws.ensure(JOB)
    await ws.sync(JOB)
    writeFileSync(join(job, 'knowledge', 'a.md'), 'job edit\n')
    const published = await ws.publish(JOB, { paths: ['knowledge'], subject: () => 'refresh: k', body: 'b', maxLines: 100 })
    assert.equal(published.pushed, true, published.error ?? published.refused ?? 'no reason')
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'job edit\n')
  } finally {
    cleanup()
  }
})

test("git in the private worktree runs no filter or hook that a job's folder names", async () => {
  const { root, repo, origin, ws, cleanup } = await setupWithJobs()
  try {
    // A filter driver that exists in the repository's config (a chat cannot write it; it is here to show what an attribute could
    // start). The attribute file and a git folder come from the agent's copy, as a chat's command would put them there.
    const marker = join(root, 'filter-ran')
    git(repo, 'config', 'filter.evil.clean', `sh -c 'touch ${marker}; cat'`)
    const job = ws.ensure(JOB)
    writeFileSync(join(job, 'knowledge', '.gitattributes'), '*.md filter=evil\n')
    writeFileSync(join(job, 'knowledge', 'a.md'), 'job edit\n')
    const refused = await ws.publish(JOB, { paths: ['knowledge'], subject: () => 's', body: 'b', maxLines: 100 })
    assert.equal(refused.pushed, false)
    assert.match(refused.refused ?? '', /git metadata/)
    rmSync(join(job, 'knowledge', '.gitattributes'))
    mkdirSync(join(job, 'knowledge', '.git', 'hooks'), { recursive: true })
    writeFileSync(join(job, 'knowledge', '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 })
    const again = await ws.publish(JOB, { paths: ['knowledge'], subject: () => 's', body: 'b', maxLines: 100 })
    assert.equal(again.pushed, false)
    assert.match(again.refused ?? '', /git metadata/)
    assert.equal(existsSync(marker), false, 'no filter and no hook ran')
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\n', 'nothing published')
  } finally {
    cleanup()
  }
})
