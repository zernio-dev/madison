import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ArchiveError, MARKER, archiveUrl, check, chooseMembers, contents, download, extract, latestVersion } from '../src/archive.mjs'
import { REPO, NEWER, VERSION, makeArchive, scratch } from './helpers.mjs'

const GOOD = ['madison-0.1.0/compose.yaml', 'madison-0.1.0/scripts/setup', 'madison-0.1.0/examples/company/madison.yaml']

test('only the files of an install are chosen; the rest of a release is left in the archive', () => {
  const names = [
    'madison-0.1.0/',
    ...GOOD,
    'madison-0.1.0/web/app.ts',
    'madison-0.1.0/.github/x.yml',
    'madison-0.1.0/examples/company/',
    'madison-0.1.0/.env',
  ]
  const members = chooseMembers(
    names,
    names.map((n) => (n.endsWith('/') ? 'd' : '-')),
  )
  assert.deepEqual(members, GOOD)
})

test('an unsafe path, a second top folder, a link in the files, and a missing file stop it', () => {
  const ok =
    (names, types = names.map(() => '-')) =>
    () =>
      chooseMembers(names, types)
  assert.throws(ok([...GOOD, 'madison-0.1.0/../evil']), ArchiveError)
  assert.throws(ok([...GOOD, '/etc/passwd']), ArchiveError)
  // A name that GNU tar escapes (not ASCII, in the C locale) or that bsdtar takes for a pattern is refused inside the files of an install, and left alone elsewhere.
  assert.throws(ok([...GOOD, 'madison-0.1.0/defaults/caf\\303\\251.md']), /does not take/)
  assert.throws(ok([...GOOD, 'madison-0.1.0/defaults/a*b.md']), /does not take/)
  assert.deepEqual(chooseMembers([...GOOD, 'madison-0.1.0/web/caf\\303\\251.png'], [...GOOD.map(() => '-'), '-']), GOOD)
  assert.throws(ok([...GOOD, 'other/compose.yaml']), /more than one top folder/)
  assert.throws(ok([...GOOD, 'madison-0.1.0/defaults/link'], [...GOOD.map(() => '-'), 'l']), /link/)
  assert.throws(ok(GOOD.slice(0, 2)), /not a Madison release/)
  assert.throws(ok(GOOD, ['-', '-']), /cannot read/)
})

test('a real archive: the install files come out, with no `.env`, no `company`, and nothing of the rest', (t) => {
  const root = scratch(t)
  const file = makeArchive(root, { files: { 'web/app.ts': 'x', '.env': 'SECRET=1', 'company/madison.yaml': 'x' } })
  const dir = join(root, 'out')
  mkdirSync(dir)
  const { names, version } = extract(readFileSync(file), dir)
  assert.ok(names.includes('compose.yaml') && names.includes('scripts/setup') && names.includes('examples/company/madison.yaml'))
  assert.equal(version, VERSION)
  assert.equal(readFileSync(join(dir, MARKER), 'utf8'), `${VERSION}\n`)
  assert.deepEqual(readdirSync(dir).sort(), [
    '.env.example',
    '.madison-release',
    'LICENSE',
    'NOTICE',
    'compose.yaml',
    'defaults',
    'docs',
    'examples',
    'scripts',
  ])
  assert.deepEqual(readdirSync(join(dir, 'scripts')).sort(), [
    'backup',
    'backup-lib.sh',
    'backup_files.py',
    'new-owner',
    'new-owner.sql',
    'restore',
    'setup',
  ])
  // Every guide: the messages of Madison name them, and they link to each other.
  assert.deepEqual(readdirSync(join(dir, 'docs/user')).sort(), readdirSync(join(REPO, 'docs/user')).sort())
  assert.ok(!existsSync(join(dir, '.env')) && !existsSync(join(dir, 'company')))
})

test('a real archive with a link in the files is refused, and nothing is written', (t) => {
  const root = scratch(t)
  const file = makeArchive(root, { extra: (folder) => symlinkSync('/etc/passwd', join(folder, 'defaults', 'link')) })
  const dir = join(root, 'out')
  mkdirSync(dir)
  assert.throws(() => extract(readFileSync(file), dir), /link/)
  assert.deepEqual(readdirSync(dir), [])
})

test('a link in the install folder is not written through, and the staging folder is gone', (t) => {
  const root = scratch(t)
  const file = makeArchive(root)
  const dir = join(root, 'out')
  mkdirSync(dir)
  const elsewhere = join(root, 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, join(dir, 'defaults'))
  // The staging folder goes in this test's own temporary folder, where nothing else makes one.
  const temp = join(root, 'tmp')
  mkdirSync(temp)
  const before = process.env.TMPDIR
  process.env.TMPDIR = temp
  t.after(() => {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
  })
  assert.throws(() => extract(readFileSync(file), dir), /is a link/)
  assert.deepEqual(readdirSync(elsewhere), [])
  assert.ok(
    !existsSync(join(dir, 'compose.yaml')),
    'compose.yaml comes last: an install that stopped halfway is not taken for a finished one',
  )
  assert.deepEqual(readdirSync(temp), [])
})

test('a file that is not an archive is refused', (t) => {
  const dir = scratch(t)
  assert.throws(() => extract(Buffer.from('hello'), dir), ArchiveError)
})

const answer = (body, { status = 200, url = 'https://codeload.github.com/x' } = {}) => ({
  ok: status === 200,
  status,
  url,
  headers: new Headers(),
  body: [Buffer.from(body)],
  json: async () => JSON.parse(body),
})

test('the download: only from GitHub', async () => {
  const bytes = 'archive bytes'
  assert.equal((await download('https://x', { fetch: async () => answer(bytes) })).toString(), bytes)
  await assert.rejects(download('https://x', { fetch: async () => answer(bytes, { url: 'https://evil.example/a' }) }), /not GitHub/)
  await assert.rejects(download('https://x', { fetch: async () => answer(bytes, { status: 404 }) }), /404/)
})

test('a release has the hash of each file of an install: another version, another text, one file more and one less are refused', (t) => {
  const right = readFileSync(makeArchive(scratch(t)))
  const { version, files } = contents(right)
  assert.equal(version, VERSION)
  assert.match(files['scripts/setup'], /^[0-9a-f]{64}$/)
  assert.ok(files['docs/user/self-hosting.md'] && !files[MARKER] && !files['README.md'])
  check(right, VERSION, files)
  check(right, VERSION)
  assert.throws(() => check(right, NEWER, files), new RegExp(`is Madison ${VERSION}, and this needs ${NEWER}`))
  const other = (changed) => readFileSync(makeArchive(scratch(t), { files: changed }))
  assert.throws(() => check(other({ 'scripts/setup': 'echo hello\n' }), VERSION, files), /scripts\/setup is different/)
  assert.throws(() => check(other({ 'defaults/more.md': 'more\n' }), VERSION, files), /defaults\/more\.md is different/)
  assert.throws(() => check(right, VERSION, { ...files, 'defaults/less.md': '0' }), /defaults\/less\.md is different/)
  // What an install does not take may differ.
  check(other({ 'README.md': 'other\n' }), VERSION, files)
})

test('no connection, also one that ends in the middle, names the address and what to do', async () => {
  const offline = async () => {
    throw new TypeError('fetch failed')
  }
  const cut = async () => ({
    ...answer(''),
    body: (async function* () {
      yield Buffer.from('half')
      throw new TypeError('terminated')
    })(),
  })
  const says = (error) => {
    assert.ok(error instanceof ArchiveError)
    assert.match(error.message, /^I could not get https:\/\/\S+\. Check your internet connection.*company proxy, set NODE_USE_ENV_PROXY=1/)
    return true
  }
  await assert.rejects(download('https://x', { fetch: offline }), says)
  await assert.rejects(download('https://x', { fetch: cut }), says)
  await assert.rejects(latestVersion({ fetch: offline }), says)
})

test('the archive of a release is the tag of that version; the newest release is read from its tag', async () => {
  assert.equal(archiveUrl('0.1.0'), 'https://github.com/zernio-dev/madison/archive/refs/tags/v0.1.0.tar.gz')
  assert.equal(await latestVersion({ fetch: async () => answer('{"tag_name":"v0.2.3"}') }), '0.2.3')
  await assert.rejects(latestVersion({ fetch: async () => answer('{"tag_name":"nightly"}') }), /do not know/)
})
