// load_skill, read_file and write_knowledge_file for agents other than Claude Code (ZERNIO-4970): only the stageable
// paths of the scope's own folder, no `..`, no links, nothing that replaces a folder.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import type { AgentRun } from '../src/agent-workspaces.ts'
import {
  type BrainFiles,
  type BrainFolder,
  localBrainFiles,
  scriptBrainFiles,
  brainPath,
  harnessTools,
  loadSkill,
  READ_MAX_BYTES,
  readBrainFile,
  WRITE_MAX_BYTES,
  writeKnowledgeFile,
} from '../src/harness-tools.ts'

type Result = Awaited<ReturnType<typeof readBrainFile>>
const out = (r: Result) => String((r.content[0] as { text: string }).text)

/** The agent's scripts, run as this user (in production they run as the agent user). */
const run: AgentRun = (script, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      '/bin/sh',
      ['-c', script, 'sh', ...args],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error(`agent script failed (${err.code}): ${stderr.toString()}`)) : resolve(stdout)),
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
function workspace(t: { after: (fn: () => void) => void }, writable = true, files: BrainFiles = localBrainFiles()) {
  const root = mkdtempSync(join(tmpdir(), 'harness-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'ws')
  mkdirSync(join(dir, 'knowledge', 'products'), { recursive: true })
  mkdirSync(join(dir, '.claude', 'skills', 'weekly-review'), { recursive: true })
  mkdirSync(join(dir, '.claude', 'skills', 'ad-copy'), { recursive: true })
  writeFileSync(join(dir, 'CLAUDE.md'), '# Madison\n')
  writeFileSync(join(dir, 'knowledge', 'INDEX.md'), '# Index\n')
  writeFileSync(join(dir, 'knowledge', 'products', 'pricing.md'), 'Pro is 20 a month.\n')
  writeFileSync(join(dir, '.claude', 'skills', 'weekly-review', 'SKILL.md'), '---\nname: weekly-review\n---\nDo the review.\n')
  writeFileSync(join(dir, '.claude', 'skills', 'ad-copy', 'SKILL.md'), 'Write ads.\n')
  writeFileSync(join(root, 'secret.env'), 'TOKEN=real\n')
  writeFileSync(join(dir, '.env'), 'TOKEN=real\n')
  mkdirSync(join(dir, 'apps'), { recursive: true })
  writeFileSync(join(dir, 'apps', 'code.ts'), 'code\n')
  const folder: BrainFolder = { dir, files, writable }
  return { root, dir, folder }
}

test('brainPath: relative, under a stageable path, NFC, no . or .., no git file, no control or format characters', () => {
  for (const ok of [
    'CLAUDE.md',
    'knowledge/INDEX.md',
    'knowledge/products',
    'assets/logo.svg',
    '.claude/skills/x/SKILL.md',
    'knowledge/café.md',
  ])
    assert.deepEqual(brainPath(ok), { path: ok }, ok)
  assert.deepEqual(brainPath('knowledge/'), { path: 'knowledge' })
  for (const bad of [
    '',
    '/etc/passwd',
    '../secret.env',
    'knowledge/../.env',
    'knowledge/./INDEX.md',
    'knowledge//INDEX.md',
    '.env',
    'apps/code.ts',
    '.claude/settings.json',
    '.claude/skills/../settings.json',
    'knowledge/.git/config',
    'knowledge/.GIT',
    'knowledge/.gitattributes',
    'knowledge/.gitignore',
    'assets/.gitmodules',
    'knowledge/deep/er/.gitignore',
    '.claude/skills/x/.GitAttributes',
    'knowledge/a\u0000b',
    'knowledge/a\u0085b',
    'knowledge/evil\u202Edm.md',
    'knowledge/zero\u200Bwidth.md',
    'knowledge/line\u2028.md',
    'knowledge/cafe\u0301.md',
    'knowledge\\INDEX.md',
    'Knowledge/INDEX.md',
    'CLAUDE.md/x',
    `knowledge/${'a'.repeat(400)}`,
    7,
  ])
    assert.ok('error' in brainPath(bad), JSON.stringify(bad))
  for (const folder of ['knowledge', 'assets', '.claude/skills', 'knowledge/'])
    assert.ok('error' in brainPath(folder, { write: true }), `write ${folder}`)
  assert.deepEqual(brainPath('CLAUDE.md', { write: true }), { path: 'CLAUDE.md' })
})

const KINDS: [string, () => BrainFiles][] = [
  ['local', () => localBrainFiles()],
  ["the agent user's scripts", () => scriptBrainFiles(run)],
]

for (const [kind, make] of KINDS) {
  test(`${kind}: read_file reads a file or lists names in a folder of the brain, and nothing else`, async (t) => {
    const { folder, dir, root } = workspace(t, true, make())
    assert.equal(out(await readBrainFile(folder, 'knowledge/INDEX.md')), '# Index\n')
    assert.equal(out(await readBrainFile(folder, 'knowledge')), 'knowledge/ has:\nINDEX.md\nproducts/\nproducts/pricing.md')
    for (const bad of ['.env', '../secret.env', 'apps/code.ts', '/etc/hostname'])
      assert.equal((await readBrainFile(folder, bad)).isError, true, bad)
    assert.match(out(await readBrainFile(folder, 'knowledge/none.md')), /There is no knowledge\/none.md/)
    assert.match(out(await readBrainFile(folder, 'knowledge/none/deeper.md')), /There is no/)
    // A link at the end or on the way is refused, even inside the brain; a listing names it and does not follow it.
    symlinkSync(join(root, 'secret.env'), join(dir, 'knowledge', 'link.md'))
    symlinkSync(root, join(dir, 'knowledge', 'up'))
    for (const path of ['knowledge/link.md', 'knowledge/up/secret.env']) {
      const r = await readBrainFile(folder, path)
      assert.equal(r.isError, true, path)
      assert.doesNotMatch(out(r), /TOKEN/)
      assert.ok(!out(r).includes(root), 'no absolute path in the answer')
    }
    const listed = out(await readBrainFile(folder, 'knowledge'))
    assert.match(listed, /link.md \(link\)/)
    assert.doesNotMatch(listed, /secret/)
    // A file in place of a folder on the way.
    assert.match(out(await readBrainFile(folder, 'knowledge/INDEX.md/x')), /is a file, not a folder/)
    // Binary, very large files, and large folders: capped, never read whole.
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'assets', 'logo.png'), Buffer.from([0x89, 0x50, 0, 1]))
    assert.match(out(await readBrainFile(folder, 'assets/logo.png')), /not a text file/)
    writeFileSync(join(dir, 'knowledge', 'big.md'), 'a'.repeat(READ_MAX_BYTES + 10))
    const big = out(await readBrainFile(folder, 'knowledge/big.md'))
    assert.match(big, new RegExp(`cut at ${READ_MAX_BYTES} bytes of ${READ_MAX_BYTES + 10}`))
    mkdirSync(join(dir, 'knowledge', 'many'))
    for (let i = 0; i < 520; i++) writeFileSync(join(dir, 'knowledge', 'many', `f${String(i).padStart(3, '0')}.md`), 'x')
    const many = out(await readBrainFile(folder, 'knowledge/many'))
    assert.match(many, /… and more/)
    assert.ok(many.split('\n').length <= 502)
  })

  test(`${kind}: load_skill gives a SKILL.md, and names the skills when the name is unknown`, async (t) => {
    const { folder, dir, root } = workspace(t, true, make())
    assert.match(out(await loadSkill(folder, 'weekly-review')), /Do the review/)
    const none = await loadSkill(folder, 'nope')
    assert.equal(none.isError, true)
    assert.match(out(none), /The skills are: ad-copy, weekly-review\./)
    for (const bad of ['../x', 'a/b', '.hidden', 'Weekly', '', 'x'.repeat(70)])
      assert.equal((await loadSkill(folder, bad)).isError, true, bad)
    rmSync(join(dir, '.claude', 'skills', 'ad-copy', 'SKILL.md'))
    symlinkSync(join(root, 'secret.env'), join(dir, '.claude', 'skills', 'ad-copy', 'SKILL.md'))
    const linked = await loadSkill(folder, 'ad-copy')
    assert.equal(linked.isError, true)
    assert.doesNotMatch(out(linked), /TOKEN/)
  })

  test(`${kind}: write_knowledge_file puts a whole text file in place, under the brain paths of a writable folder only`, async (t) => {
    const { folder, dir, root } = workspace(t, true, make())
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/products/new.md', '# New\n')), /Created knowledge\/products\/new.md/)
    assert.equal(readFileSync(join(dir, 'knowledge', 'products', 'new.md'), 'utf8'), '# New\n')
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/INDEX.md', '# Index 2\n')), /Updated/)
    assert.equal(readFileSync(join(dir, 'knowledge', 'INDEX.md'), 'utf8'), '# Index 2\n')
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/deep/er/note.md', 'x')), /Created/)
    assert.match(out(await writeKnowledgeFile(folder, 'CLAUDE.md', '# Madison 2\n')), /Updated CLAUDE.md/)
    // No temporary file is left, in the brain or beside it.
    assert.deepEqual(
      readdirSync(dir).filter((n) => n.startsWith('.write')),
      [],
    )

    for (const bad of ['.env', '../secret.env', 'apps/code.ts', '.claude/settings.json', 'knowledge/.gitattributes', '/tmp/x'])
      assert.equal((await writeKnowledgeFile(folder, bad, 'pwned')).isError, true, bad)
    assert.equal(readFileSync(join(root, 'secret.env'), 'utf8'), 'TOKEN=real\n')
    assert.equal(readFileSync(join(dir, 'apps', 'code.ts'), 'utf8'), 'code\n')

    // Never in place of a folder, never through a file where a folder must be.
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/products', 'x')), /is a folder/)
    assert.ok(existsSync(join(dir, 'knowledge', 'products', 'pricing.md')))
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/INDEX.md/x.md', 'x')), /is a file, not a folder/)
    assert.equal(readFileSync(join(dir, 'knowledge', 'INDEX.md'), 'utf8'), '# Index 2\n')

    // A link on the way or at the end is refused; a hard link is replaced, never written through.
    symlinkSync(root, join(dir, 'knowledge', 'up'))
    symlinkSync(join(root, 'secret.env'), join(dir, 'knowledge', 'link.md'))
    for (const path of ['knowledge/up/secret.env', 'knowledge/link.md'])
      assert.equal((await writeKnowledgeFile(folder, path, 'pwned')).isError, true, path)
    linkSync(join(root, 'secret.env'), join(dir, 'knowledge', 'hard.md'))
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/hard.md', 'mine')), /Updated/)
    assert.equal(readFileSync(join(root, 'secret.env'), 'utf8'), 'TOKEN=real\n')
    assert.equal(readFileSync(join(dir, 'knowledge', 'hard.md'), 'utf8'), 'mine')

    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/big.md', 'a'.repeat(WRITE_MAX_BYTES + 1))), /over the limit/)
    assert.match(out(await writeKnowledgeFile(folder, 'knowledge/nul.md', 'a\u0000b')), /no NUL/)
    assert.equal((await writeKnowledgeFile(folder, 'knowledge/x.md', 7)).isError, true)

    // A workspace that is gone is not made again.
    const gone = { ...folder, dir: join(root, 'gone') }
    assert.equal((await writeKnowledgeFile(gone, 'knowledge/x.md', 'x')).isError, true)
    assert.ok(!existsSync(join(root, 'gone')))

    const { folder: readOnly, dir: jobDir } = workspace(t, false, make())
    assert.match(out(await writeKnowledgeFile(readOnly, 'knowledge/x.md', 'x')), /may not change/)
    assert.ok(!existsSync(join(jobDir, 'knowledge', 'x.md')))
  })
}

test('the tools without a folder say so and touch nothing', async () => {
  const tools = harnessTools(null)
  assert.deepEqual(
    tools.map((x) => x.name),
    ['load_skill', 'read_file', 'write_knowledge_file'],
  )
  for (const x of tools) assert.equal((await x.handler({ name: 'a', path: 'knowledge/a.md', content: 'x' } as never, {})).isError, true)
})
