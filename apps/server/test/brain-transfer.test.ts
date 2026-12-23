import '../../../scripts/checks/test-temp.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { createApp } from '../src/app.ts'
import {
  BrainTransfer,
  brainTransfer,
  keepClaudeWorkspaceId,
  keepWorkspaceId,
  TransferError,
  type ImportMode,
} from '../src/brain-transfer.ts'
import type { Exclusive } from '../src/company-accounts.ts'
import { LOCAL_MAIN } from '../src/overlay.ts'
import type { GitExec } from '../src/staging.ts'
import { readZip } from '../src/zip.ts'
import { rawZip, zipOf } from './zips.ts'

const SETTINGS = `# My company
workspace:
  id: dani-bikes # chosen once
  name: Dani's Bikes
accounts: []
`

const git = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
const queue: Exclusive = (fn) => fn()
const realGit: GitExec = async (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' })

/** A company folder as scripts/setup makes it: a git repository on main, here with a few files, hidden ones and an ignored one. */
async function inCompany(run: (dir: string) => Promise<void>, { remote = false }: { remote?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'madison-brain-'))
  const bare = `${dir}-remote`
  try {
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'config', 'user.name', 'Test')
    git(dir, 'config', 'user.email', 'test@example.com')
    const files: Record<string, string> = {
      'madison.yaml': SETTINGS,
      'CLAUDE.md': '# Dani\n',
      'knowledge/business/icp.md': 'who buys\n',
      'knowledge/business/goals.md': 'grow\n',
      'assets/brand/colors.md': 'red\n',
      '.gitignore': 'secret.json\nscratch/\n*.local\n',
      '.claude/settings.json': '{}\n',
    }
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'My company')
    // Not in git: an ignored file and folder, and a .env that only a person put there (git ignores it here too).
    writeFileSync(join(dir, 'secret.json'), '{"key":"x"}')
    mkdirSync(join(dir, 'scratch'))
    writeFileSync(join(dir, 'scratch', 'note.md'), 'scratch')
    if (remote) {
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
      git(dir, 'remote', 'add', 'origin', bare)
      git(dir, 'push', '-q', 'origin', 'main')
      git(dir, 'fetch', '-q', 'origin')
    }
    await run(dir)
  } finally {
    for (const path of [dir, bare]) rmSync(path, { recursive: true, force: true })
  }
}

const transferOf = (dir: string, { exec = realGit, local = true }: { exec?: GitExec; local?: boolean } = {}) =>
  new BrainTransfer(dir, () => {}, { exec, exclusive: queue, local })

async function exported(transfer: BrainTransfer): Promise<{ name: string; zip: Buffer }> {
  const { name, files } = await transfer.exportList()
  const pieces: Buffer[] = []
  for await (const piece of transfer.exportZip(files)) pieces.push(piece)
  return { name, zip: Buffer.concat(pieces) }
}

const filesOf = (zip: Buffer) => Object.fromEntries(readZip(zip).map((file) => [file.path, file.read().toString('utf8')]))

async function imported(transfer: BrainTransfer, zip: Buffer, mode: ImportMode) {
  const plan = await transfer.preview(zip)
  return { plan, result: await transfer.apply(zip, mode, plan.token) }
}

const refusedWith = (reason: RegExp) => (err: unknown) => err instanceof TransferError && reason.test(err.message)

test('the export has the files of the brain only: no .git, no hidden file, no .env, nothing that git ignores, no link', () =>
  inCompany(async (dir) => {
    writeFileSync(join(dir, '.env'), 'ZERNIO_API_KEY=x')
    writeFileSync(join(dir, 'knowledge', 'prod.env'), 'TOKEN=x')
    symlinkSync('/etc/hostname', join(dir, 'knowledge', 'outside.md'))
    symlinkSync('business', join(dir, 'knowledge', 'linked'))
    const { name, zip } = await exported(transferOf(dir))
    assert.equal(name, 'dani-bikes-brain.zip')
    assert.deepEqual(Object.keys(filesOf(zip)).sort(), [
      'CLAUDE.md',
      'assets/brand/colors.md',
      'knowledge/business/goals.md',
      'knowledge/business/icp.md',
      'madison.yaml',
    ])
    assert.equal(filesOf(zip)['madison.yaml'], SETTINGS)
  }))

test('the same zip back with Merge changes nothing; one file edited is one change, committed, and the id stays', () =>
  inCompany(async (dir) => {
    const transfer = transferOf(dir)
    const { zip } = await exported(transfer)
    const head = git(dir, 'rev-parse', 'HEAD')
    const same = await imported(transfer, zip, 'merge')
    assert.deepEqual([same.plan.added, same.plan.changed, same.plan.removed, same.plan.unchanged], [[], [], [], 5])
    assert.deepEqual(same.result, { commit: null, added: 0, changed: 0, removed: 0, settingsChanged: false })
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head)

    const files = filesOf(zip)
    const edited = await zipOf({ ...files, 'knowledge/business/icp.md': 'who buys, and why\n' })
    const once = await imported(transfer, edited, 'merge')
    assert.deepEqual(once.plan.changed, ['knowledge/business/icp.md'])
    assert.equal(once.result.changed, 1)
    assert.equal(readFileSync(join(dir, 'knowledge/business/icp.md'), 'utf8'), 'who buys, and why\n')
    assert.equal(git(dir, 'rev-parse', 'HEAD'), once.result.commit)
    assert.equal(git(dir, 'rev-parse', 'HEAD^'), head)
    assert.equal(git(dir, 'log', '-1', '--format=%s'), 'brain: import of a zip (merge): 0 new, 1 changed, 0 removed')
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '')
    // Undone with git, as the toast says.
    git(dir, 'revert', '--no-edit', 'HEAD')
    assert.equal(readFileSync(join(dir, 'knowledge/business/icp.md'), 'utf8'), 'who buys\n')
    // Nothing of the import is left in git's folder.
    assert.deepEqual(
      readdirSync(join(dir, '.git')).filter((name) => name.startsWith('madison-import-')),
      [],
    )
  }))

test('Merge keeps the files that the zip has not; Replace removes them, but never madison.yaml, a hidden file or an ignored one', () =>
  inCompany(async (dir) => {
    const zip = await zipOf({ 'CLAUDE.md': '# New\n', 'knowledge/new.md': 'new\n' })
    const transfer = transferOf(dir)
    const plan = await transfer.preview(zip)
    assert.deepEqual(plan.added, ['knowledge/new.md'])
    assert.deepEqual(plan.changed, ['CLAUDE.md'])
    assert.deepEqual(plan.removed, ['assets/brand/colors.md', 'knowledge/business/goals.md', 'knowledge/business/icp.md'])
    assert.equal(plan.settings, null)
    const result = await transfer.apply(zip, 'replace', plan.token)
    assert.deepEqual([result.added, result.changed, result.removed], [1, 1, 3])
    assert.equal(existsSync(join(dir, 'assets')), false, 'an emptied folder goes')
    assert.equal(existsSync(join(dir, 'knowledge/business')), false)
    for (const kept of ['madison.yaml', '.gitignore', '.claude/settings.json', 'secret.json', 'scratch/note.md'])
      assert.ok(existsSync(join(dir, kept)), kept)
    assert.equal(git(dir, 'ls-files', 'knowledge'), 'knowledge/new.md')
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '')
  }))

test("the zip's id is not taken: the one here stays, and the name comes from the zip", () =>
  inCompany(async (dir) => {
    const theirs = SETTINGS.replace('id: dani-bikes', 'id: other-co').replace("name: Dani's Bikes", 'name: Dani Cycles')
    const zip = await zipOf({ 'madison.yaml': theirs })
    const transfer = transferOf(dir)
    const plan = await transfer.preview(zip)
    assert.deepEqual(plan.workspace, { id: 'dani-bikes', zipId: 'other-co', name: "Dani's Bikes", zipName: 'Dani Cycles' })
    assert.deepEqual(parse(plan.settings!).workspace, { id: 'dani-bikes', name: 'Dani Cycles' })
    const { settingsChanged } = await transfer.apply(zip, 'merge', plan.token)
    assert.equal(settingsChanged, true)
    const now = readFileSync(join(dir, 'madison.yaml'), 'utf8')
    assert.deepEqual(parse(now).workspace, { id: 'dani-bikes', name: 'Dani Cycles' })
    assert.match(now, /^# My company/)
    // With no id, the id of here is put in; with no workspace, one is made.
    assert.deepEqual(parse(keepWorkspaceId('accounts: []\n', 'x').text).workspace, { id: 'x' })
    assert.throws(() => keepWorkspaceId('- a list\n', 'x'), /no settings/)
    assert.throws(() => keepWorkspaceId('a: [', 'x'), /not valid YAML/)
  }))

test("CLAUDE.md of the zip keeps the workspace id of here on its id line, which the agent's queries read", () =>
  inCompany(async (dir) => {
    const claude = (id: string) => `# Madison\n\n## Ad accounts\n\nWorkspace id in Madison's database: \`${id}\`\n\nThe rest.\n`
    const zip = await zipOf({ 'CLAUDE.md': claude('acme') })
    const transfer = transferOf(dir)
    const plan = await transfer.preview(zip)
    assert.ok(plan.added.includes('CLAUDE.md') || plan.changed.includes('CLAUDE.md'))
    await transfer.apply(zip, 'merge', plan.token)
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), claude('dani-bikes'))
    // The same zip again is no change: the text is compared as it would be written.
    const again = await transfer.preview(zip)
    assert.deepEqual([again.added, again.changed], [[], []])
    assert.equal(keepClaudeWorkspaceId('No id line here.\n', 'x'), 'No id line here.\n')
    // A Windows file keeps its line endings; a CLAUDE.md that is not UTF-8 is taken as it is.
    assert.equal(
      keepClaudeWorkspaceId("Workspace id in Madison's database: `acme`\r\nNext\r\n", 'x'),
      "Workspace id in Madison's database: `x`\r\nNext\r\n",
    )
    const binary = Buffer.from([0xff, 0xfe, 0x00, 0x41])
    const other = await zipOf({ 'CLAUDE.md': binary })
    await transfer.apply(other, 'merge', (await transfer.preview(other)).token)
    assert.deepEqual(readFileSync(join(dir, 'CLAUDE.md')), binary)
  }))

test('a zip of the folder itself (company/...) is read from inside that folder; hidden entries and __MACOSX are left out', () =>
  inCompany(async (dir) => {
    const zip = await zipOf({
      'company/madison.yaml': SETTINGS,
      'company/knowledge/x.md': 'x',
      'company/.git/config': '[core]',
      'company/.env': 'A=1',
      '__MACOSX/company/._x.md': 'junk',
      'company/secret.json': 'theirs',
    })
    const plan = await transferOf(dir).preview(zip)
    assert.deepEqual(plan.added, ['knowledge/x.md'])
    assert.deepEqual(plan.skipped, ['__MACOSX/company/._x.md', 'company/.env', 'company/.git/config', 'company/secret.json'])
  }))

test('an import is refused when the zip changed, the folder changed, or the folder has changes that are not committed', () =>
  inCompany(async (dir) => {
    const transfer = transferOf(dir)
    const zip = await zipOf({ 'knowledge/x.md': 'x' })
    const plan = await transfer.preview(zip)
    await assert.rejects(
      transfer.apply(await zipOf({ 'knowledge/x.md': 'y' }), 'merge', plan.token),
      refusedWith(/changed since you looked/),
    )
    writeFileSync(join(dir, 'CLAUDE.md'), 'edited by hand')
    await assert.rejects(transfer.preview(zip), refusedWith(/CLAUDE.md .*not committed/))
    git(dir, 'commit', '-qam', 'by hand')
    await assert.rejects(transfer.apply(zip, 'merge', plan.token), refusedWith(/changed since you looked/))
    writeFileSync(join(dir, 'knowledge', 'new.md'), 'untracked')
    await assert.rejects(transfer.preview(zip), refusedWith(/new.md .*not committed/))
    rmSync(join(dir, 'knowledge', 'new.md'))
    // A hidden file with changes does not stop it.
    writeFileSync(join(dir, '.DS_Store'), 'mac')
    await transfer.preview(zip)
    git(dir, 'checkout', '-q', '-b', 'other')
    await assert.rejects(transfer.preview(zip), refusedWith(/not on its main branch/))
  }))

test('a folder of the brain that is a link here is not written through', () =>
  inCompany(async (dir) => {
    const outside = mkdtempSync(join(tmpdir(), 'madison-outside-'))
    try {
      symlinkSync(outside, join(dir, 'notes'))
      git(dir, 'add', 'notes')
      git(dir, 'commit', '-qm', 'a link')
      await assert.rejects(transferOf(dir).preview(await zipOf({ 'notes/evil.md': 'x' })), refusedWith(/is a link here/))
      assert.deepEqual(readdirSync(outside), [])
      // A file here and a folder in the zip: refused with Merge, taken with Replace (the file goes first).
      const zip = await zipOf({ 'CLAUDE.md/x.md': 'x' })
      const transfer = transferOf(dir)
      const plan = await transfer.preview(zip)
      assert.match(plan.mergeConflict ?? '', /CLAUDE.md is a file here and a folder in the zip: only Replace/)
      await assert.rejects(transfer.apply(zip, 'merge', plan.token), refusedWith(/only Replace/))
      await transfer.apply(zip, 'replace', plan.token)
      assert.equal(readFileSync(join(dir, 'CLAUDE.md', 'x.md'), 'utf8'), 'x')
      // With Merge, a file here that the zip does not remove is refused at once.
      writeFileSync(join(dir, 'knowledge.md'), 'a file')
      git(dir, 'add', 'knowledge.md')
      git(dir, 'commit', '-qm', 'a file')
      await assert.rejects(transfer.preview(await zipOf({ 'knowledge.md/x.md': 'x', 'knowledge.md': 'y' })), /twice|a file and a folder/)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  }))

test('a path that git ignores is left out even when it is not there yet; a name that finds another file here is refused', () =>
  inCompany(async (dir) => {
    const transfer = transferOf(dir)
    const plan = await transfer.preview(
      await zipOf({ 'knowledge/notes.local': 'x', 'knowledge/"q".local': 'x', 'knowledge/café.local': 'x', 'knowledge/a.md': 'a' }),
    )
    assert.deepEqual(plan.added, ['knowledge/a.md'])
    assert.deepEqual(plan.skipped, ['knowledge/"q".local', 'knowledge/café.local', 'knowledge/notes.local'])
    // A name that finds something here that is not a file of the brain is never written over: a pipe, a folder.
    execFileSync('mkfifo', [join(dir, 'knowledge', 'pipe.md')])
    await assert.rejects(transfer.preview(await zipOf({ 'knowledge/pipe.md': 'x' })), refusedWith(/special file here/))
    await assert.rejects(transfer.preview(await zipOf({ knowledge: 'x' })), refusedWith(/a folder here and a file in the zip/))
  }))

test('a file that is a link is replaced, not followed; Replace removes a link', () =>
  inCompany(async (dir) => {
    const outside = mkdtempSync(join(tmpdir(), 'madison-outside-'))
    try {
      writeFileSync(join(outside, 'target.md'), 'outside')
      symlinkSync(join(outside, 'target.md'), join(dir, 'knowledge', 'linked.md'))
      symlinkSync(join(outside, 'target.md'), join(dir, 'knowledge', 'other.md'))
      git(dir, 'add', 'knowledge')
      git(dir, 'commit', '-qm', 'links')
      const transfer = transferOf(dir)
      const zip = await zipOf({ ...filesOf((await exported(transfer)).zip), 'knowledge/linked.md': 'inside' })
      const plan = await transfer.preview(zip)
      assert.deepEqual(plan.changed, ['knowledge/linked.md'])
      assert.deepEqual(plan.removed, ['knowledge/other.md'])
      await transfer.apply(zip, 'replace', plan.token)
      assert.equal(readFileSync(join(outside, 'target.md'), 'utf8'), 'outside')
      assert.equal(lstatSync(join(dir, 'knowledge', 'linked.md')).isFile(), true)
      assert.equal(readFileSync(join(dir, 'knowledge', 'linked.md'), 'utf8'), 'inside')
      assert.equal(existsSync(join(dir, 'knowledge', 'other.md')), false)
      assert.equal(existsSync(join(outside, 'target.md')), true)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  }))

test('a bad zip is refused before any change, with its reason', () =>
  inCompany(async (dir) => {
    const transfer = transferOf(dir)
    await assert.rejects(transfer.preview(Buffer.from('not a zip')), refusedWith(/not a zip/))
    await assert.rejects(transfer.preview(rawZip([{ name: '../evil.md', data: Buffer.from('x') }])), refusedWith(/\.\./))
    await assert.rejects(transfer.preview(rawZip([{ name: 'link', data: Buffer.from('/etc'), mode: 0o120777 }])), refusedWith(/link/))
    await assert.rejects(transfer.preview(await zipOf({ '.git/config': 'x' })), refusedWith(/no file of a brain/))
    await assert.rejects(transfer.preview(await zipOf({ 'madison.yaml': '- not settings' })), refusedWith(/no settings/))
    const large = `# ${'x'.repeat(300 * 1024)}\nworkspace: { id: x }\n`
    await assert.rejects(transfer.preview(await zipOf({ 'madison.yaml': large })), refusedWith(/over 256 KB/))
    assert.equal(git(dir, 'status', '--porcelain'), '')
  }))

test('when git fails, every file is back as it was and no commit stays', () =>
  inCompany(async (dir) => {
    const failing: GitExec = async (cwd, args) => {
      if (args.includes('commit')) throw Object.assign(new Error('git commit failed'), { stderr: 'fatal: no' })
      return realGit(cwd, args)
    }
    const transfer = transferOf(dir, { exec: failing })
    const head = git(dir, 'rev-parse', 'HEAD')
    const zip = await zipOf({ 'CLAUDE.md': '# New\n', 'knowledge/new/deep.md': 'new\n' })
    const plan = await transfer.preview(zip)
    await assert.rejects(transfer.apply(zip, 'replace', plan.token), refusedWith(/as it was/))
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
    assert.equal(git(dir, 'status', '--porcelain'), '')
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '# Dani\n')
    assert.equal(readFileSync(join(dir, 'assets/brand/colors.md'), 'utf8'), 'red\n')
    assert.equal(existsSync(join(dir, 'knowledge/new')), false)
    assert.deepEqual(
      readdirSync(join(dir, '.git')).filter((name) => name.startsWith('madison-import-')),
      [],
    )
  }))

test('a new file that appears between the look and the import is not written over, and nothing of the import stays', () =>
  inCompany(async (dir) => {
    const sneaky: GitExec = async (cwd, args) => {
      // The step just before the files move: a person saves a file of the same name.
      if (args.includes('--absolute-git-dir')) writeFileSync(join(dir, 'knowledge', 'new.md'), 'by hand')
      return realGit(cwd, args)
    }
    const transfer = transferOf(dir, { exec: sneaky })
    const head = git(dir, 'rev-parse', 'HEAD')
    // `assets/aaa.md` moves in first, so the refusal must take it back.
    const zip = await zipOf({ 'CLAUDE.md': '# New\n', 'assets/aaa.md': 'first', 'knowledge/new.md': 'from the zip' })
    const plan = await transfer.preview(zip)
    await assert.rejects(transfer.apply(zip, 'merge', plan.token), refusedWith(/as it was/))
    assert.equal(existsSync(join(dir, 'assets', 'aaa.md')), false)
    assert.deepEqual(
      readdirSync(join(dir, '.git')).filter((name) => name.startsWith('madison-import-')),
      [],
    )
    assert.equal(readFileSync(join(dir, 'knowledge', 'new.md'), 'utf8'), 'by hand')
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '# Dani\n')
    assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
  }))

test('with a remote, the import is pushed; a push that fails takes the commit and the files back', () =>
  inCompany(
    async (dir) => {
      const zip = await zipOf({ 'knowledge/x.md': 'x' })
      const pushed = transferOf(dir, { local: false })
      const { result } = await imported(pushed, zip, 'merge')
      assert.equal(git(dir, 'rev-parse', 'origin/main'), result.commit)

      const failing: GitExec = async (cwd, args) => {
        if (args.includes('push')) throw new Error('push refused')
        return realGit(cwd, args)
      }
      const transfer = transferOf(dir, { exec: failing, local: false })
      const head = git(dir, 'rev-parse', 'HEAD')
      const second = await zipOf({ 'knowledge/y.md': 'y' })
      const plan = await transfer.preview(second)
      await assert.rejects(transfer.apply(second, 'merge', plan.token), refusedWith(/as it was/))
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
      assert.equal(existsSync(join(dir, 'knowledge/y.md')), false)
      assert.equal(git(dir, 'status', '--porcelain'), '')
    },
    { remote: true },
  ))

test('the routes: the token, a self-hosted install, a company folder; preview then import', () =>
  inCompany(async (dir) => {
    const token = 't'.repeat(32)
    const appOf = (brain: BrainTransfer | null, auth = 'local') =>
      createApp({
        store: {} as never,
        manager: {} as never,
        jobs: {} as never,
        cfg: { token, zernioApiKey: null } as never,
        version: 'test',
        log: () => {},
        adChanges: {} as never,
        titles: {} as never,
        brain,
        env: { MADISON_AUTH: auth },
      })
    const headers = { authorization: `Bearer ${token}` }
    const app = appOf(transferOf(dir))
    assert.equal((await app.request('/company/brain/export', { headers: { authorization: 'Bearer wrong' } })).status, 401)
    assert.equal((await appOf(null).request('/company/brain/export', { headers })).status, 404)
    assert.equal((await appOf(transferOf(dir), 'zernio').request('/company/brain/export', { headers })).status, 404)

    const exportedNow = await app.request('/company/brain/export', { headers })
    assert.equal(exportedNow.status, 200)
    assert.equal(exportedNow.headers.get('content-disposition'), 'attachment; filename="dani-bikes-brain.zip"')
    const zip = Buffer.from(await exportedNow.arrayBuffer())
    assert.equal(Object.keys(filesOf(zip)).length, 5)

    const post = (query: string, body: Buffer) => app.request(`/company/brain/import?${query}`, { method: 'POST', headers, body })
    assert.equal((await post('mode=other', zip)).status, 400)
    assert.equal((await post('mode=merge', zip)).status, 400, 'no token')
    assert.equal((await post('mode=preview', Buffer.from('nope'))).status, 400)
    const edited = await zipOf({ ...filesOf(zip), 'CLAUDE.md': '# Edited\n' })
    const preview = (await (await post('mode=preview', edited)).json()) as { plan: { changed: string[]; token: string } }
    assert.deepEqual(preview.plan.changed, ['CLAUDE.md'])
    assert.equal((await post(`mode=merge&token=${'0'.repeat(64)}`, edited)).status, 409)
    const done = await post(`mode=merge&token=${preview.plan.token}`, edited)
    assert.equal(done.status, 200)
    const { result } = (await done.json()) as { result: { changed: number; commit: string } }
    assert.equal(result.changed, 1)
    const undo = (commit: string) => app.request(`/company/brain/import?mode=undo&commit=${commit}`, { method: 'POST', headers })
    assert.equal((await undo('abc')).status, 400)
    assert.equal((await undo('0'.repeat(40))).status, 409)
    assert.equal((await undo(result.commit)).status, 200)
  }))

test('Undo takes an import back with one more commit; Replace comes back whole', () =>
  inCompany(async (dir) => {
    const transfer = transferOf(dir)
    const head = git(dir, 'rev-parse', 'HEAD')
    const theirs = SETTINGS.replace("name: Dani's Bikes", 'name: Dani Cycles')
    const zip = await zipOf({ 'CLAUDE.md': '# New\n', 'knowledge/new.md': 'new\n', 'madison.yaml': theirs })
    const { result } = await imported(transfer, zip, 'replace')
    assert.equal(existsSync(join(dir, 'assets/brand/colors.md')), false)
    const undone = await transfer.undoImport(result.commit!)
    assert.equal(undone.settingsChanged, true)
    assert.equal(git(dir, 'rev-parse', 'HEAD'), undone.commit)
    assert.equal(git(dir, 'log', '-1', '--format=%s'), `brain: undo the import ${result.commit!.slice(0, 7)}`)
    assert.equal(git(dir, 'diff', '--name-only', head, 'HEAD'), '')
    assert.equal(readFileSync(join(dir, 'assets/brand/colors.md'), 'utf8'), 'red\n')
    assert.equal(existsSync(join(dir, 'knowledge/new.md')), false)
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '')
    // Only the last commit, and only an import.
    await assert.rejects(transfer.undoImport(result.commit!), refusedWith(/changed since the import/))
    await assert.rejects(transfer.undoImport(undone.commit), refusedWith(/not an import/))
  }))

test('an Undo that git does not take leaves the brain as the import left it', () =>
  inCompany(
    async (dir) => {
      const zip = await zipOf({ 'CLAUDE.md': '# New\n', 'knowledge/new.md': 'new\n' })
      const { result } = await imported(transferOf(dir, { local: false }), zip, 'replace')
      const failing: GitExec = async (cwd, args) => {
        if (args.includes('push')) throw new Error('push refused')
        return realGit(cwd, args)
      }
      await assert.rejects(
        transferOf(dir, { exec: failing, local: false }).undoImport(result.commit!),
        refusedWith(/as the import left it/),
      )
      assert.equal(git(dir, 'rev-parse', 'HEAD'), result.commit)
      assert.equal(git(dir, 'status', '--porcelain'), '')
      assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '# New\n')
      assert.equal(existsSync(join(dir, 'assets/brand/colors.md')), false)
      assert.deepEqual(
        readdirSync(join(dir, '.git')).filter((name) => name.startsWith('madison-import-')),
        [],
      )
    },
    { remote: true },
  ))

test('only a company folder of its own, with settings, has an export and an import', () =>
  inCompany(async (dir) => {
    assert.ok(brainTransfer({ split: true, companyDir: dir, mainRef: LOCAL_MAIN }, () => {}, queue))
    assert.equal(
      brainTransfer({ split: false, companyDir: dir, mainRef: LOCAL_MAIN }, () => {}, queue),
      null,
    )
    assert.equal(
      brainTransfer(null, () => {}, queue),
      null,
    )
    rmSync(join(dir, 'madison.yaml'))
    assert.equal(
      brainTransfer({ split: true, companyDir: dir, mainRef: LOCAL_MAIN }, () => {}, queue),
      null,
    )
    assert.equal(lstatSync(dir).isDirectory(), true)
  }))
