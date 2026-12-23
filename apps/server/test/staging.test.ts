import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { SAFE_GIT } from '../src/agent-workspaces.ts'
import { ALWAYS_LOADED_CAP } from '../src/always-loaded.ts'
import { SessionManager } from '../src/agent.ts'
import { createApp } from '../src/app.ts'
import {
  addedControl,
  COMMIT_AUTHOR,
  largeDiff,
  type CommitResult,
  commitSubject,
  overCapMessage,
  parseNumstat,
  parseRaw,
  STAGED_CHANGED,
  TOO_LARGE_TO_SHOW,
  transcriptsDirOf,
  Workspaces,
} from '../src/staging.ts'
import { Store } from '../src/store.ts'
import { approveNow } from './approve-now.ts'

test('commit subject names up to three files', () => {
  assert.equal(commitSubject(['knowledge/a.md']), 'learn: update a.md')
  assert.equal(commitSubject(['k/a.md', 'k/b.md', 'k/c.md', 'k/d.md', 'k/e.md']), 'learn: update a.md, b.md, c.md and 2 more')
})

test('raw diff and numstat parsing', () => {
  const line = (status: string, path: string) => `:100644 100644 aaaa bbbb ${status}\0${path}\0`
  assert.deepEqual(
    parseRaw(line('M', 'knowledge/a.md') + line('A', 'knowledge/ñ "x".md') + line('D', 'knowledge/old.md') + line('T', 'link.md')),
    [
      { path: 'knowledge/a.md', status: 'modified' },
      { path: 'knowledge/ñ "x".md', status: 'added' },
      { path: 'knowledge/old.md', status: 'deleted' },
      { path: 'link.md', status: 'modified' },
    ],
  )
  assert.deepEqual(parseNumstat('3\t1\tknowledge/a.md\0-\t-\timg.png\x002\t0\t\0old.md\0new.md\x001\t1\tz.md\0'), {
    'new.md': { additions: 2, deletions: 0 },
    'z.md': { additions: 1, deletions: 1 },
    'knowledge/a.md': { additions: 3, deletions: 1 },
    'img.png': { additions: 0, deletions: 0 },
  })
})

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'VM',
  GIT_AUTHOR_EMAIL: 'vm@example.com',
  GIT_COMMITTER_NAME: 'VM',
  GIT_COMMITTER_EMAIL: 'vm@example.com',
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV })

/** A bare origin with one commit, a live checkout of it, and an empty worktree root. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'workspaces-'))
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
  const transcripts = join(root, 'claude-projects')
  const ws = new Workspaces(repo, join(root, 'worktrees'), {
    log: (m) => log.push(m),
    transcriptsRoot: transcripts,
    exec: async (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV }),
  })
  return { root, origin, repo, ws, log, transcripts, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('a conversation gets its own worktree; edits there stay out of the live checkout and are reported with diffs', async () => {
  const { repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    assert.ok(existsSync(join(dir, '.git')))
    assert.equal(ws.ensure('s1'), dir, 'idempotent')
    assert.deepEqual(await ws.status('s1'), [])

    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'new\n')
    writeFileSync(join(dir, 'server.ts'), 'changed\n')
    rmSync(join(dir, '.claude', 'skills', 'README.md'))

    const staged = await ws.status('s1')
    assert.deepEqual(
      staged.map(({ diff, ...rest }) => rest),
      [
        { path: '.claude/skills/README.md', status: 'deleted', additions: 0, deletions: 1 },
        { path: 'knowledge/a.md', status: 'modified', additions: 1, deletions: 0 },
        { path: 'knowledge/new.md', status: 'added', additions: 1, deletions: 0 },
      ],
    )
    assert.match(staged[1]!.diff, /\+b$/m)
    assert.match(staged[2]!.diff, /\+new$/m)
    assert.equal(git(repo, 'status', '--porcelain').trim(), '', 'the live checkout is untouched')
  } finally {
    cleanup()
  }
})

test('approve commits the staged files as Madison on top of origin/main and pushes; the worktree ends clean', async () => {
  const { origin, repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    writeFileSync(join(dir, 'server.ts'), 'changed\n')
    // main moves on meanwhile (another conversation's learning)
    writeFileSync(join(repo, 'knowledge', 'other.md'), 'o\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'learn: other')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')

    const result = await approveNow(ws, 's1', 'staff@example.com')
    assert.equal(result.pushed, true, result.error ?? '')
    assert.deepEqual(result.files, ['knowledge/a.md'])
    assert.equal(execFileSync('git', ['--git-dir', origin, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), result.sha)
    assert.equal(git(dir, 'log', '-1', '--format=%an <%ae>').trim(), COMMIT_AUTHOR)
    assert.equal(git(dir, 'log', '-1', '--format=%s').trim(), 'learn: update a.md')
    assert.match(git(dir, 'log', '-1', '--format=%b'), /approved by staff@example\.com/)
    assert.equal(git(dir, 'log', '--format=%s', '-3').trim(), 'learn: update a.md\nlearn: other\ninit', 'rebased onto the moved main')
    assert.deepEqual(await ws.status('s1'), [])
    assert.equal(readFileSync(join(dir, 'server.ts'), 'utf8'), 'changed\n', 'non-knowledge edits are neither committed nor touched')
    assert.deepEqual(await approveNow(ws, 's1', null), { sha: null, files: [], pushed: false })
  } finally {
    cleanup()
  }
})

test('reject drops the staged edits, remove deletes the worktree, sync fast-forwards to origin/main', async () => {
  const { repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'new\n')
    assert.deepEqual(await ws.reject('s1'), ['knowledge/a.md', 'knowledge/new.md'])
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'a\n')
    assert.equal(existsSync(join(dir, 'knowledge', 'new.md')), false)
    assert.deepEqual(await ws.status('s1'), [])
    assert.deepEqual(await ws.reject('s1'), [])

    writeFileSync(join(repo, 'knowledge', 'other.md'), 'o\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'learn: other')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    await ws.sync('s1')
    assert.ok(existsSync(join(dir, 'knowledge', 'other.md')), 'worktree follows main')

    await ws.remove('s1')
    assert.equal(existsSync(dir), false)
    assert.equal(git(repo, 'worktree', 'list').trim().split('\n').length, 1)
    await ws.remove('s1')
    assert.deepEqual(await ws.status('s1'), [], 'no worktree, nothing staged')
  } finally {
    cleanup()
  }
})

test('a change that does not reach main stays staged, and can be published again', async () => {
  const { root, origin, repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nc\n')
    git(repo, 'remote', 'set-url', 'origin', join(root, 'missing.git'))
    const result = await approveNow(ws, 's1', null)
    assert.deepEqual([result.sha, result.pushed], [null, false])
    assert.match(result.refused!, /could not send the change to the company repository\. Publish it again, or discard it/)
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['knowledge/a.md'],
    )
    git(repo, 'remote', 'set-url', 'origin', origin)
    assert.equal((await approveNow(ws, 's1', null)).pushed, true)
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\nc\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('an edit that the chat takes back is off the list: also a first file of its folder, with other edits', async () => {
  const { ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    const paths = async () => (await ws.status('s1')).map((f) => f.path)
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'assets', 'x.md'), 'x\n')
    assert.deepEqual(await paths(), ['assets/x.md'])
    rmSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    assert.deepEqual(await paths(), ['knowledge/a.md'])
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\n')
    assert.deepEqual(await paths(), [])
  } finally {
    cleanup()
  }
})

test("a commit that the chat makes in its worktree counts as edits: the list has them, and a publish adds the list's files only", async () => {
  const { origin, repo, root, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    git(dir, 'checkout', '-q', '-b', 'mine')
    writeFileSync(join(dir, 'server.ts'), 'other code\n')
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'new\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'own')
    const own = git(repo, 'rev-parse', 'mine')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    const shown = await ws.stagedSet('s1')
    assert.deepEqual(
      shown.files.map((f) => f.path),
      ['knowledge/a.md', 'knowledge/new.md'],
    )
    assert.equal(git(repo, 'rev-parse', 'mine'), own, 'no branch moves')
    const before = git(origin, 'rev-parse', 'main').trim()
    const result = await ws.approve('s1', { userEmail: null, seen: shown.version })
    assert.equal(result.pushed, true, result.refused ?? 'not pushed')
    assert.deepEqual(git(origin, 'diff', '--name-only', before, 'main').trim().split('\n'), ['knowledge/a.md', 'knowledge/new.md'])
    assert.equal(git(origin, 'rev-list', '--count', `${before}..main`).trim(), '1')

    // One made while the publish runs, after the commit is checked: before the rebase, just before the push, and with a push that fails.
    for (const step of ['commit', 'push', 'failed push']) {
      const id = `late-${step.replace(' ', '-')}`
      const late = new Workspaces(repo, join(root, 'worktrees'), {
        transcriptsRoot: join(root, 'claude-projects'),
        exec: async (cwd, args) => {
          const commit = () => {
            writeFileSync(join(cwd, 'knowledge', `${id}.md`), 'late\n')
            git(cwd, 'add', '.')
            git(cwd, 'commit', '-q', '-m', 'late')
          }
          if (args[0] === 'push' && step !== 'commit') commit()
          if (args[0] === 'push' && step === 'failed push') throw new Error('no push')
          const out = git(cwd, ...args)
          if (args[0] === 'commit' && step === 'commit') commit()
          return out
        },
      })
      const at = late.ensure(id)
      writeFileSync(join(at, 'knowledge', `edit-${id}.md`), 'edit\n')
      const end = await approveNow(late, id, null)
      assert.equal(git(origin, 'ls-tree', '-r', '--name-only', 'main').includes(`knowledge/${id}.md`), false)
      assert.equal(end.pushed, step === 'push')
      if (end.pushed) assert.equal(end.sha, git(origin, 'rev-parse', 'main').trim())
      assert.equal(readFileSync(join(at, 'knowledge', `${id}.md`), 'utf8'), 'late\n', 'its file stays')
      assert.deepEqual(
        (await ws.status(id)).map((f) => f.path),
        [...(end.pushed ? [] : [`knowledge/edit-${id}.md`]), `knowledge/${id}.md`],
      )
    }
  } finally {
    cleanup()
  }
})

test('after a conflict and a discard, the chat is on what main has now, and its next edit is published', async () => {
  const { origin, repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'mine\n')
    writeFileSync(join(repo, 'knowledge', 'a.md'), 'theirs\n')
    git(repo, 'commit', '-qam', 'theirs')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    const conflict = await approveNow(ws, 's1', null)
    assert.match(conflict.refused!, /has a newer .*a\.md, changed in the same place\. Discard this change/)
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'mine\n')
    assert.deepEqual(await ws.reject('s1'), ['knowledge/a.md'])
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'theirs\n')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'theirs\nmine\n')
    assert.equal((await approveNow(ws, 's1', null)).pushed, true)
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'theirs\nmine\n')
  } finally {
    cleanup()
  }
})

test('a push that arrives is a publish, also when git reports a failure', async () => {
  const { origin, repo, root, cleanup } = setup()
  try {
    const ws = new Workspaces(repo, join(root, 'worktrees'), {
      transcriptsRoot: join(root, 'claude-projects'),
      exec: async (cwd, args) => {
        const out = git(cwd, ...args)
        if (args[0] === 'push') throw new Error('timed out')
        return out
      },
    })
    writeFileSync(join(ws.ensure('s1'), 'knowledge', 'a.md'), 'a\nb\n')
    const result = await approveNow(ws, 's1', null)
    assert.deepEqual([result.pushed, result.sha], [true, git(origin, 'rev-parse', 'main').trim()])
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test("a publish moves no branch that the chat checked out, takes main from the remote's branch only, and a chat with no common commit can discard", async () => {
  const { origin, repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    git(dir, 'checkout', '-q', '-b', 'release')
    const release = git(repo, 'rev-parse', 'release')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\n1\n')
    assert.equal((await approveNow(ws, 's1', null)).pushed, true)
    assert.equal(git(repo, 'rev-parse', 'release'), release)

    writeFileSync(join(dir, 'server.ts'), 'other code\n')
    git(dir, 'commit', '-qam', 'own')
    git(dir, 'tag', 'origin/main')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    assert.equal((await approveNow(ws, 's1', null)).pushed, true)
    assert.equal(git(origin, 'show', 'main:server.ts'), 'code\n')

    git(dir, 'checkout', '-q', '--orphan', 'alone')
    git(dir, 'commit', '-q', '-m', 'alone')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'other\n')
    await assert.rejects(ws.status('s1'))
    await ws.reject('s1')
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'a\nb\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test('a path the conversation creates (assets) is staged, published and discarded like the others', async () => {
  const { origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    assert.deepEqual(await ws.status('s1'), [], 'a missing assets folder is not an error')
    mkdirSync(join(dir, 'assets', 'copy'), { recursive: true })
    writeFileSync(join(dir, 'assets', 'copy', 'lines.md'), 'one\n')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => [f.path, f.status]),
      [['assets/copy/lines.md', 'added']],
    )
    assert.deepEqual(await ws.reject('s1'), ['assets/copy/lines.md'])
    assert.equal(existsSync(join(dir, 'assets')), false)

    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'assets', 'INDEX.md'), 'index\n')
    const result = await approveNow(ws, 's1', 'a@example.com')
    assert.equal(result.pushed, true, result.error ?? 'not pushed')
    assert.deepEqual(result.files, ['assets/INDEX.md'])
    assert.equal(git(origin, 'show', 'main:assets/INDEX.md'), 'index\n')
  } finally {
    cleanup()
  }
})

test("only too much output makes a file's diff too large to show: git run both ways, and any other failure stays one", async () => {
  const tooMuch = ['-e', 'process.stdout.write("x".repeat(100))']
  const options = { maxBuffer: 10 }
  const later = await promisify(execFile)(process.execPath, tooMuch, options).then(
    () => null,
    (err: unknown) => err,
  )
  assert.equal(largeDiff(later), TOO_LARGE_TO_SHOW)
  let now: unknown = null
  try {
    execFileSync(process.execPath, tooMuch, options)
  } catch (err) {
    now = err
  }
  assert.equal(largeDiff(now), TOO_LARGE_TO_SHOW)
  const other = Object.assign(new Error('git failed'), { code: 128 })
  assert.throws(() => largeDiff(other), /git failed/)
})

test('the diffs of several files come from one command, also with the start of a diff in a text', async () => {
  const { repo, root, cleanup } = setup()
  try {
    const calls: string[][] = []
    const ws = new Workspaces(repo, join(root, 'worktrees'), {
      transcriptsRoot: join(root, 'claude-projects'),
      exec: async (cwd, args) => {
        calls.push([...args])
        return git(cwd, ...args)
      },
    })
    const dir = ws.ensure('s1')
    const text = 'one\rdiff --git a/x b/x\ndiff --git a/y b/y\n'
    for (const name of ['b.md', 'c.md', 'd é.md']) writeFileSync(join(dir, 'knowledge', name), `${name}\n${text}`)
    const files = await ws.status('s1')
    assert.deepEqual(
      files.map((f) => f.path),
      ['knowledge/b.md', 'knowledge/c.md', 'knowledge/d é.md'],
    )
    for (const [i, name] of ['b.md', 'c.md', 'd é.md'].entries()) assert.ok(files[i]!.diff.includes(`+${name}\n`), files[i]!.diff)
    assert.equal(calls.filter((args) => args.includes('diff') && !args.includes('--numstat')).length, 1)
  } finally {
    cleanup()
  }
})

test('a file whose diff is too large to show stays in the list with its name, and the change can be published', async () => {
  const { origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'assets', 'large.csv'), 'a line of a large export\n'.repeat(700_000))
    writeFileSync(join(dir, 'assets', 'small.md'), 'one\n')
    const files = await ws.status('s1')
    assert.deepEqual(
      files.map((f) => [f.path, f.status, f.additions]),
      [
        ['assets/large.csv', 'added', 700_000],
        ['assets/small.md', 'added', 1],
      ],
    )
    assert.equal(files[0]!.diff, TOO_LARGE_TO_SHOW)
    assert.match(files[1]!.diff, /\+one/)
    const result = await approveNow(ws, 's1', 'a@example.com')
    assert.equal(result.pushed, true, result.refused ?? 'not pushed')
    assert.equal(git(origin, 'show', 'main:assets/small.md'), 'one\n')
    assert.equal(git(origin, 'cat-file', '-s', 'main:assets/large.csv').trim(), String(25 * 700_000))
  } finally {
    cleanup()
  }
})

test('publish commits what an unattended run changed under its paths and refuses what it must', async () => {
  const { origin, repo, ws, cleanup } = setup()
  try {
    mkdirSync(join(repo, 'knowledge', 'products'))
    writeFileSync(join(repo, 'knowledge', 'products', 'p.md'), 'one\n')
    git(repo, 'add', 'knowledge/products/p.md')
    git(repo, 'commit', '-q', '-m', 'products')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    const request = {
      paths: ['knowledge/products'],
      subject: (files: string[]) => `refresh: products (${files.length})`,
      body: 'Written by a job.',
      maxLines: 5,
    }

    let dir = ws.ensure('job-1')
    assert.deepEqual(await ws.publish('job-1', request), { sha: null, files: [], pushed: false }, 'nothing changed')
    writeFileSync(join(dir, 'knowledge', 'products', 'p.md'), 'one\ntwo\n')
    writeFileSync(join(dir, 'knowledge', 'products', 'q.md'), 'new\n')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'outside its paths\n')
    const seen: string[] = []
    const ok = await ws.publish('job-1', { ...request, check: (_d, files) => (seen.push(...files.map((f) => f.path)), null) })
    assert.equal(ok.pushed, true, ok.error ?? ok.refused ?? 'not pushed')
    assert.deepEqual(ok.files, ['knowledge/products/p.md', 'knowledge/products/q.md'])
    assert.deepEqual(seen, ok.files)
    assert.equal(git(origin, 'show', 'main:knowledge/products/p.md'), 'one\ntwo\n')
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\n', 'nothing outside its paths is committed')
    assert.match(
      git(origin, 'log', '-1', '--format=%an|%s|%b', 'main'),
      /^Madison\|refresh: products \(2\)\|- knowledge\/products\/p\.md\n- knowledge\/products\/q\.md\n\nWritten by a job\./,
    )
    await ws.remove('job-1')

    const refused = async (key: string, change: (dir: string) => void, extra: object = {}) => {
      dir = ws.ensure(key)
      await ws.sync(key)
      change(dir)
      const result = await ws.publish(key, { ...request, ...extra })
      assert.equal(result.pushed, false)
      await ws.remove(key)
      return result.refused
    }
    assert.match((await refused('job-2', (d) => rmSync(join(d, 'knowledge', 'products', 'q.md'))))!, /q\.md was deleted/)
    assert.match(
      (await refused('job-3', (d) => writeFileSync(join(d, 'knowledge', 'products', 'p.md'), 'x\n'.repeat(9))))!,
      /changed lines, over the limit of 5/,
    )
    assert.equal(
      await refused('job-4', (d) => writeFileSync(join(d, 'knowledge', 'products', 'p.md'), 'bad\n'), {
        check: () => 'p.md: no frontmatter title',
      }),
      'p.md: no frontmatter title',
    )
    assert.equal(git(origin, 'show', 'main:knowledge/products/p.md'), 'one\ntwo\n', 'refused changes never reach main')
  } finally {
    cleanup()
  }
})

/** The fixture with a CLAUDE.md that imports `knowledge/rules.md`, both together `bytes` bytes on main. */
function setupLoaded(bytes: number) {
  const s = setup()
  const master = '# M\n\n@knowledge/rules.md\n'
  /** Lines of 10 bytes, so separate edits merge. */
  const rules = (size: number) =>
    'x'
      .repeat(9)
      .concat('\n')
      .repeat(Math.ceil(size / 10))
      .slice(-size)
  const toMain = (path: string, text: string) => {
    git(s.repo, 'pull', '-q', 'origin', 'main')
    writeFileSync(join(s.repo, path), text)
    git(s.repo, 'add', '.')
    git(s.repo, 'commit', '-q', '-m', `main: ${path}`)
    git(s.repo, 'push', '-q', 'origin', 'HEAD:main')
  }
  toMain('CLAUDE.md', master)
  const start = rules(bytes - master.length)
  toMain('knowledge/rules.md', start)
  const mainSha = () => git(s.origin, 'rev-parse', 'main').trim()
  return { ...s, start, toMain, mainSha }
}

test('approve refuses what would put every chat over the cap, and keeps the change staged', async () => {
  const { ws, start, mainSha, cleanup } = setupLoaded(ALWAYS_LOADED_CAP - 100)
  try {
    const dir = ws.ensure('s1')
    const head = git(dir, 'rev-parse', 'HEAD')
    const main = mainSha()
    const over = `${start}${'y'.repeat(512)}`
    writeFileSync(join(dir, 'knowledge', 'rules.md'), over)
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    const staged = await ws.status('s1')
    const result = await approveNow(ws, 's1', 'staff@example.com')
    assert.deepEqual(result, {
      sha: null,
      files: ['knowledge/a.md', 'knowledge/rules.md'],
      pushed: false,
      refused:
        'This change makes the instructions every chat loads 40,412 bytes, over the limit of 40,000. Move detail into a file read on demand, then publish again.',
    })
    assert.deepEqual(await ws.status('s1'), staged, 'still staged')
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head, 'nothing committed')
    assert.equal(mainSha(), main, 'nothing pushed')

    // Detail moved to a file read on demand: the same conversation publishes.
    writeFileSync(join(dir, 'knowledge', 'rules.md'), `${start}${'y'.repeat(100)}`)
    writeFileSync(join(dir, 'knowledge', 'detail.md'), 'y'.repeat(50_000))
    const ok = await approveNow(ws, 's1', null)
    assert.equal(ok.pushed, true, ok.error ?? ok.refused ?? 'not pushed')
  } finally {
    cleanup()
  }
})

test('over the cap already: a change that shrinks the files, or leaves them alone, still publishes', async () => {
  const { ws, start, cleanup } = setupLoaded(ALWAYS_LOADED_CAP + 5_000)
  try {
    const dir = ws.ensure('s1')
    const publish = async () => {
      const result = await approveNow(ws, 's1', null)
      return result.refused ?? result.error ?? (result.pushed ? 'pushed' : 'nothing')
    }
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    assert.equal(await publish(), 'pushed', 'a file read on demand')
    writeFileSync(join(dir, 'knowledge', 'rules.md'), `${start}y\n`)
    assert.match(await publish(), /45,002 bytes/)
    writeFileSync(join(dir, 'knowledge', 'rules.md'), start.slice(1_000))
    assert.equal(await publish(), 'pushed', 'smaller, still over')
  } finally {
    cleanup()
  }
})

test('the size check measures the edits on top of what main has now', async () => {
  const { ws, start, toMain, cleanup } = setupLoaded(ALWAYS_LOADED_CAP - 1_000)
  try {
    const one = ws.ensure('s1')
    const two = ws.ensure('s2')
    const three = ws.ensure('s3')
    // Each fits alone. Main takes one of them (at the top of the file) while the others wait.
    toMain('knowledge/rules.md', `${'m'.repeat(599)}\n${start}`)
    writeFileSync(join(one, 'knowledge', 'rules.md'), `${start}${'y'.repeat(600)}`)
    assert.match((await approveNow(ws, 's1', null)).refused!, /40,200 bytes/)
    // A new import counts with its file.
    writeFileSync(join(two, 'CLAUDE.md'), `${readFileSync(join(two, 'CLAUDE.md'), 'utf8')}@knowledge/new.md\n`)
    writeFileSync(join(two, 'knowledge', 'new.md'), 'n'.repeat(500))
    assert.match((await approveNow(ws, 's2', null)).refused!, /40,118 bytes/)
    // A conflict is not measured: the rebase reports it, as before.
    writeFileSync(join(three, 'knowledge', 'rules.md'), `${'z'.repeat(2_000)}\n${start}`)
    const conflicted = await approveNow(ws, 's3', null)
    assert.match(conflicted.refused!, /has a newer rules\.md|has a newer knowledge\/rules\.md/)
    assert.equal(conflicted.pushed, false)
  } finally {
    cleanup()
  }
})

test('a merge with main that is too large to measure is no conflict: nothing is published, and the change stays staged', async () => {
  const { ws, start, toMain, mainSha, cleanup } = setupLoaded(ALWAYS_LOADED_CAP - 1_000)
  try {
    const dir = ws.ensure('s1')
    toMain('knowledge/rules.md', `${'m'.repeat(599)}\n${start}`)
    const main = mainSha()
    writeFileSync(join(dir, 'knowledge', 'rules.md'), `${start}${'yyyyyyyyy\n'.repeat(1_800_000)}`)
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, false)
    assert.match(result.refused!, /could not commit the change/)
    assert.equal(mainSha(), main)
    assert.deepEqual(
      (await ws.status('s1')).map((f) => [f.path, f.diff]),
      [['knowledge/rules.md', TOO_LARGE_TO_SHOW]],
    )
  } finally {
    cleanup()
  }
})

test('the size check counts a change that did not reach main before; an import that is no file adds nothing', async () => {
  const { root, origin, repo, ws, start, toMain, cleanup } = setupLoaded(ALWAYS_LOADED_CAP - 1_000)
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'rules.md'), `${start}${'y'.repeat(800)}`)
    git(repo, 'remote', 'set-url', 'origin', join(root, 'missing.git'))
    assert.ok((await approveNow(ws, 's1', null)).refused)
    git(repo, 'remote', 'set-url', 'origin', origin)
    toMain('knowledge/rules.md', `${'m'.repeat(599)}\n${start}`)
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    assert.match((await approveNow(ws, 's1', null)).refused!, /40,400 bytes/)

    const two = ws.ensure('s2')
    writeFileSync(join(two, 'CLAUDE.md'), `${readFileSync(join(two, 'CLAUDE.md'), 'utf8')}@knowledge\n@../x.md\n@/etc/hostname\n`)
    const ok = await approveNow(ws, 's2', null)
    assert.equal(ok.pushed, true, ok.error ?? ok.refused ?? 'not pushed')
  } finally {
    cleanup()
  }
})

test('an unattended publish is held to the same cap', async () => {
  const { ws, start, mainSha, cleanup } = setupLoaded(ALWAYS_LOADED_CAP)
  try {
    const main = mainSha()
    const dir = ws.ensure('job-1')
    const request = { subject: () => 'refresh', body: 'b', maxLines: 99 }
    writeFileSync(join(dir, 'knowledge', 'rules.md'), `${start}y`)
    assert.match((await ws.publish('job-1', { ...request, paths: ['knowledge'] })).refused!, /40,001 bytes/)
    assert.equal(mainSha(), main)
    // Only what the job may publish counts.
    writeFileSync(join(dir, 'CLAUDE.md'), 'not published\n'.repeat(100))
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    const ok = await ws.publish('job-1', { ...request, paths: ['knowledge/a.md'] })
    assert.equal(ok.pushed, true, ok.error ?? ok.refused ?? 'not pushed')
  } finally {
    cleanup()
  }
})

test('purge removes the worktree with its staged edits and the CLI conversation files kept for it, and only those', async () => {
  const { ws, transcripts, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    const other = ws.ensure('s2')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'staged\n')
    const files = transcriptsDirOf(transcripts, dir)
    const otherFiles = transcriptsDirOf(transcripts, other)
    assert.equal(files, join(transcripts, dir.replace(/[^a-zA-Z0-9]/g, '-')))
    mkdirSync(files, { recursive: true })
    mkdirSync(otherFiles, { recursive: true })
    writeFileSync(join(files, 'sdk-1.jsonl'), '{}\n')
    await ws.purge('s1')
    assert.equal(existsSync(dir), false)
    assert.equal(existsSync(files), false)
    assert.ok(existsSync(other) && existsSync(otherFiles), 'other conversations keep theirs')
    await ws.purge('s1')
  } finally {
    cleanup()
  }
})

test('the worktree git runs with plain arguments and commits whatever the worktree holds (no agent user: the agent is this user)', async () => {
  const { root, repo, cleanup } = setup()
  try {
    const calls: string[][] = []
    const ws = new Workspaces(repo, join(root, 'worktrees'), {
      transcriptsRoot: join(root, 'claude-projects'),
      exec: async (cwd, args) => {
        calls.push(args)
        return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV })
      },
    })
    const dir = ws.ensure('s1')
    symlinkSync(join(root, 'outside.md'), join(dir, 'knowledge', 'link.md'))
    writeFileSync(join(root, 'outside.md'), 'x\n')
    await ws.status('s1')
    assert.ok(calls.length > 0)
    assert.ok(
      calls.every((args) => !args.includes('--git-dir') && !args.includes('-c')),
      'no new git options',
    )
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.error?.includes('not a plain file') ?? false, false, 'no new refusal')
    assert.ok(result.sha, 'committed as before')
  } finally {
    cleanup()
  }
})

test('a publish names the set that the person saw: any other content is not committed, and stays staged', async () => {
  const { origin, root, repo, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    const file = join(dir, 'knowledge', 'a.md')
    const added = join(dir, 'knowledge', 'n.md')
    const commits = () => git(origin, 'log', '--oneline', 'main').trim().split('\n').length
    writeFileSync(file, 'a\nb\n')
    const shown = await ws.stagedSet('s1')
    assert.deepEqual(await ws.stagedSet('s1'), shown, 'the same files have the same version')

    const others: [string, () => void, () => void][] = [
      ['an edit', () => writeFileSync(file, 'a\nc\n'), () => writeFileSync(file, 'a\nb\n')],
      ['a new file', () => writeFileSync(added, 'n\n'), () => rmSync(added)],
      ['a removal', () => rmSync(file), () => writeFileSync(file, 'a\nb\n')],
      ['another mode', () => chmodSync(file, 0o755), () => chmodSync(file, 0o644)],
    ]
    for (const [what, change, back] of others) {
      change()
      const refused = await ws.approve('s1', { userEmail: null, seen: shown.version })
      assert.deepEqual([what, refused.sha, refused.pushed, refused.changed, refused.refused], [what, null, false, true, STAGED_CHANGED])
      assert.notEqual((await ws.stagedSet('s1')).version, shown.version, what)
      back()
    }
    // Past the part of a diff that the card shows, too.
    const long = 'x'.repeat(30_000)
    writeFileSync(file, `${long}\nend\n`)
    const clipped = await ws.stagedSet('s1')
    writeFileSync(file, `${long}\nother end\n`)
    const lines = (diff: string) => diff.replace(/^index .*$/m, '')
    const now = (await ws.stagedSet('s1')).files[0]!.diff
    assert.equal(lines(now), lines(clipped.files[0]!.diff), 'the shown lines of the diff are the same')
    assert.equal((await ws.approve('s1', { userEmail: null, seen: clipped.version })).changed, true)
    for (const other of ['', 'x']) assert.equal((await ws.approve('s1', { userEmail: null, seen: other })).changed, true)
    assert.equal(commits(), 1, 'nothing reached main')

    // Written between the look at the files and the add of the commit, and between that add and the commit.
    writeFileSync(file, 'a\nb\n')
    for (const step of ['add', 'commit']) {
      let adds = 0
      const late = new Workspaces(repo, join(root, 'worktrees'), {
        log: () => {},
        transcriptsRoot: join(root, 'claude-projects'),
        exec: async (cwd, args) => {
          if (args[0] === 'add' && args[1] === '-A') adds += 1
          if (step === 'add' ? args[1] === '-A' && adds === 2 : args[0] === 'commit') {
            writeFileSync(join(cwd, 'knowledge', 'a.md'), 'late\n')
            if (step === 'commit') git(cwd, 'add', 'knowledge/a.md')
          }
          return git(cwd, ...args)
        },
      })
      const refused = await late.approve('s1', { userEmail: null, seen: shown.version })
      assert.deepEqual([step, refused.sha, refused.pushed, refused.changed], [step, null, false, true])
      assert.equal(commits(), 1, 'nothing reached main')
      assert.equal(git(dir, 'log', '--oneline', 'origin/main..HEAD'), '', 'no commit is left in the worktree')
      assert.deepEqual(
        (await ws.status('s1')).map((f) => f.path),
        ['knowledge/a.md'],
        'still staged',
      )
      writeFileSync(file, 'a\nb\n')
    }

    // What the person saw is what reaches main.
    const done = await ws.approve('s1', { userEmail: null, seen: shown.version })
    assert.equal(done.pushed, true, done.error ?? done.refused)
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\nb\n')
  } finally {
    cleanup()
  }
})

test('POST /sessions/:id/staged: an approve names its set; for another one the chat gets the new list, with the reason', async () => {
  const { origin, root, repo, ws, cleanup } = setup()
  try {
    const token = 't'.repeat(32)
    const id = 'a'.repeat(24)
    const store = new Store(':memory:')
    store.createSession({ id, userEmail: 'a@example.com', permissionMode: 'default', model: null })
    const cfg = { token, agentCwd: repo, worktreesDir: join(root, 'worktrees'), mcp: { servers: {} } }
    const manager = new SessionManager(store, cfg as never, () => {}, ws as never)
    const app = createApp({ store, manager, cfg, version: 't', log: () => {} } as never)
    const decide = async (body: object) => {
      const response = await app.request(`/sessions/${id}/staged`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ userEmail: 'a@example.com', ...body }),
      })
      const { error } = (await response.json()) as { error?: { message: string } }
      return [response.status, error?.message]
    }
    const events = () => store.eventsAfter(id, 0).map((e) => [e.type, e.payload])
    const file = join(ws.ensure(id), 'knowledge', 'a.md')
    writeFileSync(file, 'a\nb\n')
    const first = await ws.stagedSet(id)
    writeFileSync(file, 'a\nc\n')
    const second = await ws.stagedSet(id)

    // An app from before the versions sends none.
    const [status, message] = await decide({ decision: 'approve' })
    assert.equal(status, 409)
    assert.match(String(message), /different versions, so nothing was published\. The owner updates both with/)
    assert.deepEqual(events(), [])
    assert.deepEqual(await decide({ decision: 'approve', seen: first.version }), [409, STAGED_CHANGED])
    assert.deepEqual(events(), [['session.staged', second]])
    assert.equal(git(origin, 'log', '--oneline', 'main').trim().split('\n').length, 1, 'nothing reached main')

    assert.deepEqual(await decide({ decision: 'approve', seen: second.version }), [200, undefined])
    assert.equal(events().at(-1)![0], 'session.committed')
    assert.equal(git(origin, 'show', 'main:knowledge/a.md'), 'a\nc\n')
    // Pressed again in a tab that still shows it: that card gets empty.
    assert.deepEqual(await decide({ decision: 'approve', seen: second.version }), [409, STAGED_CHANGED])
    assert.deepEqual((events().at(-1)![1] as { files: unknown[] }).files, [])
    assert.deepEqual(await decide({ decision: 'reject' }), [200, undefined])
  } finally {
    cleanup()
  }
})

test('POST /sessions/:id/staged: a refused publish is a 409 with the reason and no event; any other outcome is an event', async () => {
  const token = 't'.repeat(32)
  const id = 'a'.repeat(24)
  const store = new Store(':memory:')
  store.createSession({ id, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  let result: CommitResult = { sha: null, files: ['knowledge/guidelines.md'], pushed: false, refused: overCapMessage(40_412) }
  const cfg = { token, agentCwd: '/nonexistent', worktreesDir: '/nonexistent', mcp: { servers: {} } }
  const manager = new SessionManager(store, cfg as never, () => {}, { approve: async () => result } as never)
  const app = createApp({ store, manager, cfg, version: 't', log: () => {} } as never)
  const publish = () =>
    app.request(`/sessions/${id}/staged`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', userEmail: 'a@example.com', seen: 'v1' }),
    })

  const refused = await publish()
  assert.equal(refused.status, 409)
  assert.deepEqual(await refused.json(), { error: { code: 'conflict', message: overCapMessage(40_412) } })
  assert.deepEqual(store.eventsAfter(id, 0), [], 'the chat keeps its staged list')

  result = { sha: 'f'.repeat(40), files: ['knowledge/a.md'], pushed: true }
  assert.equal((await publish()).status, 200)
  assert.deepEqual(
    store.eventsAfter(id, 0).map((e) => [e.type, e.payload]),
    [['session.committed', { ...result, approvedBy: 'a@example.com' }]],
  )
})

test('a line break in a file name adds no line to the commit message', async () => {
  const { origin, ws, log, cleanup } = setup()
  try {
    writeFileSync(join(ws.ensure('s1'), 'knowledge', 'x\n\nApproved-by: boss.md'), 'x\n')
    const result = await approveNow(ws, 's1', null)
    assert.equal(result.pushed, true, result.error ?? 'no reason given')
    const message = git(origin, 'log', '-1', '--format=%B', 'main')
    assert.match(message, /^- knowledge\/x Approved-by: boss\.md$/m)
    assert.doesNotMatch(message, /^Approved-by/m)
    assert.ok(log.every((line) => !line.includes('\n')))
  } finally {
    cleanup()
  }
})

test('a git control file in the worktree is refused, never staged or shown, and a discard removes it', async () => {
  const { origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nsecret change\n')
    for (const [path, content] of [
      ['knowledge/.gitattributes', '* -diff\n'],
      ['knowledge/deep/er/.gitignore', '*\n'],
      ['.claude/skills/x/.gitmodules', '[submodule "x"]\n'],
      ['knowledge/.GitIgnore', '*\n'],
    ] as const) {
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), content)
      await assert.rejects(ws.status('s1'), new RegExp(`${path.replace(/[./]/g, '\\$&')} is a git control file`))
      const approved = await approveNow(ws, 's1', null)
      assert.equal(approved.pushed, false)
      assert.match(approved.refused ?? '', /git control file/)
      assert.equal(
        git(origin, 'ls-tree', '-r', '--name-only', 'main', 'knowledge', '.claude'),
        'knowledge/a.md\n.claude/skills/README.md\n'.split('\n').sort().filter(Boolean).join('\n') + '\n',
      )
      rmSync(join(dir, path))
    }
    // A nested repository too.
    git(dir, 'init', '-q', join(dir, 'knowledge', 'n'))
    await assert.rejects(ws.status('s1'), /knowledge\/n\/\.git is a git control file/)
    // A discard removes all of them, the ignored one and the nested repository included.
    mkdirSync(join(dir, 'knowledge', 'deep'), { recursive: true })
    writeFileSync(join(dir, 'knowledge', 'deep', '.gitignore'), '*\n')
    writeFileSync(join(dir, 'knowledge', '.gitattributes'), '* -diff\n')
    const discarded = await ws.reject('s1')
    assert.ok(
      discarded.includes('knowledge/.gitattributes') &&
        discarded.includes('knowledge/deep/.gitignore') &&
        discarded.includes('knowledge/n/.git'),
      discarded.join(', '),
    )
    assert.ok(discarded.includes('knowledge/a.md'))
    for (const gone of ['knowledge/.gitattributes', 'knowledge/deep/.gitignore', 'knowledge/n/.git'])
      assert.equal(existsSync(join(dir, gone)), false, gone)
    assert.equal(readFileSync(join(dir, 'knowledge', 'a.md'), 'utf8'), 'a\n')
    assert.deepEqual(await ws.status('s1'), [])
  } finally {
    cleanup()
  }
})

test("the company's own git control file passes while unchanged, and a change to it is refused", async () => {
  const { repo, origin, ws, cleanup } = setup()
  try {
    writeFileSync(join(repo, 'knowledge', '.gitattributes'), '*.md text\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'attributes')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    const staged = await ws.status('s1')
    assert.deepEqual(
      staged.map((f) => f.path),
      ['knowledge/a.md'],
    )
    assert.match(staged[0]!.diff, /\+b$/m)
    writeFileSync(join(dir, 'knowledge', '.gitattributes'), '* -diff\n')
    await assert.rejects(ws.status('s1'), /knowledge\/\.gitattributes is a git control file/)
    assert.deepEqual((await ws.reject('s1')).sort(), ['knowledge/.gitattributes', 'knowledge/a.md'])
    assert.equal(readFileSync(join(dir, 'knowledge', '.gitattributes'), 'utf8'), '*.md text\n', 'the company version is back')
    assert.equal(git(origin, 'log', '--oneline', 'main').trim().split('\n').length, 2)
  } finally {
    cleanup()
  }
})

test('a control file above the brain folders is refused too, and one made after the check is not committed', async () => {
  const { root, repo, origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nhidden\n')
    for (const path of ['.gitattributes', '.claude/.gitattributes', '.GITIGNORE']) {
      writeFileSync(join(dir, path), 'knowledge/** -diff\n')
      await assert.rejects(ws.status('s1'), new RegExp(`${path.replace(/[./]/g, '\\$&')} is a git control file`))
      const published = await ws.publish('s1', { paths: ['knowledge', '.claude/skills'], subject: () => 's', body: 'b', maxLines: 1000 })
      assert.equal(published.pushed, false)
      assert.match(published.error ?? '', /git control file/)
      rmSync(join(dir, path))
    }
    // A file made between the check and the commit (a background process of the chat).
    const late = new Workspaces(repo, join(root, 'worktrees'), {
      log: () => {},
      transcriptsRoot: join(root, 'claude-projects'),
      exec: async (cwd, args) => {
        if (args[0] === 'add' && args[1] === '-A') writeFileSync(join(cwd, 'knowledge', '.gitattributes'), '* -diff\n')
        return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV })
      },
    })
    const approved = await approveNow(late, 's1', null)
    assert.equal(approved.pushed, false)
    assert.match(approved.refused ?? '', /knowledge\/\.gitattributes is a git control file/)
    assert.equal(git(origin, 'log', '--oneline', 'main').trim().split('\n').length, 1, 'nothing reached main')
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), '', 'nothing is left staged in the index')
    assert.ok((await ws.reject('s1')).includes('knowledge/.gitattributes'))
    assert.equal(existsSync(join(dir, 'knowledge', '.gitattributes')), false)
  } finally {
    cleanup()
  }
})

test('addedControl: added or changed control files and gitlinks, never a deletion', () => {
  const raw = [
    ':000000 100644 0000000 587be6b A',
    'knowledge/.gitignore',
    ':000000 160000 0000000 7465f60 A',
    'knowledge/sub',
    ':100644 000000 587be6b 0000000 D',
    '.claude/skills/x/.gitignore',
    ':100644 100644 1111111 2222222 M',
    '.claude/skills/y/.GitAttributes',
    ':000000 100644 0000000 587be6b A',
    'knowledge/.github-notes.md',
    '',
  ].join('\0')
  assert.deepEqual(addedControl(raw), ['knowledge/.gitignore', 'knowledge/sub', '.claude/skills/y/.GitAttributes'])
  assert.deepEqual(addedControl(''), [])
})

test("a chat may delete a skill folder with the company's .gitignore in it; a discard puts a changed company file back", async () => {
  const { repo, origin, ws, cleanup } = setup()
  try {
    mkdirSync(join(repo, '.claude', 'skills', 'x'), { recursive: true })
    writeFileSync(join(repo, '.claude', 'skills', 'x', 'SKILL.md'), 'x\n')
    writeFileSync(join(repo, '.claude', 'skills', 'x', '.gitignore'), 'node_modules\n')
    writeFileSync(join(repo, '.gitignore'), 'tmp/\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'skill')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    const dir = ws.ensure('s1')
    // The company's top-level .gitignore, changed by the chat: refused, and a discard puts it back.
    writeFileSync(join(dir, '.gitignore'), 'knowledge/\n')
    await assert.rejects(ws.status('s1'), /^Error: \.gitignore is a git control file/)
    assert.deepEqual(await ws.reject('s1'), ['.gitignore'])
    assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), 'tmp/\n')
    rmSync(join(dir, '.claude', 'skills', 'x'), { recursive: true })
    const approved = await approveNow(ws, 's1', null)
    assert.equal(approved.pushed, true, approved.error ?? approved.refused ?? 'no reason given')
    assert.equal(git(origin, 'ls-tree', '-r', '--name-only', 'main', '.claude/skills/x'), '')
  } finally {
    cleanup()
  }
})

test('a nested repository made after the check is not committed; a folder that cannot be read is named without its full path', async () => {
  const { root, repo, origin, ws, cleanup } = setup()
  try {
    const dir = ws.ensure('s1')
    writeFileSync(join(dir, 'knowledge', 'a.md'), 'a\nb\n')
    // With the git settings of the agent-user setups too, which hide submodules from a diff by default.
    const late = new Workspaces(repo, join(root, 'worktrees'), {
      log: () => {},
      transcriptsRoot: join(root, 'claude-projects'),
      gitConfig: SAFE_GIT,
      exec: async (cwd, args) => {
        if (args.includes('add') && args.includes('-A')) {
          const sub = join(cwd, 'knowledge', 'sub')
          mkdirSync(sub)
          git(sub, 'init', '-q')
          git(sub, 'commit', '-q', '--allow-empty', '-m', 'x')
        }
        return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV })
      },
    })
    const approved = await late.approve('s1', { userEmail: null, seen: (await ws.stagedSet('s1')).version })
    assert.equal(approved.pushed, false)
    assert.match(approved.refused ?? '', /knowledge\/sub is a git control file/)
    assert.equal(git(origin, 'log', '--oneline', 'main').trim().split('\n').length, 1, 'nothing reached main')
    assert.ok((await ws.reject('s1')).includes('knowledge/sub/.git'))
    assert.equal(existsSync(join(dir, 'knowledge', 'sub', '.git')), false)

    // .claude replaced by a file: nothing to walk there, and no error.
    rmSync(join(dir, '.claude'), { recursive: true })
    writeFileSync(join(dir, '.claude'), 'x\n')
    assert.deepEqual(
      (await ws.status('s1')).map((f) => f.path),
      ['.claude/skills/README.md'],
    )
    await ws.reject('s1')
    if (process.getuid?.() === 0) return // root reads any folder
    mkdirSync(join(dir, 'knowledge', 'closed'))
    chmodSync(join(dir, 'knowledge', 'closed'), 0o000)
    try {
      await assert.rejects(
        ws.status('s1'),
        (err: Error) => /^knowledge\/closed cannot be read \(EACCES\)$/.test(err.message) && !err.message.includes(root),
      )
    } finally {
      chmodSync(join(dir, 'knowledge', 'closed'), 0o755)
    }
  } finally {
    cleanup()
  }
})
