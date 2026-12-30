import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createApp, type Deps } from '../src/app.ts'
import { appMessageText } from '../src/app-chats.ts'
import { ALWAYS_LOADED_CAP, alwaysLoaded } from '../src/always-loaded.ts'
import {
  checkKnowledgeFile,
  checkProductFile,
  clip,
  COMMAND_NAME,
  firstSentence,
  namedPaths,
  parseAssetIndex,
  parseFrontmatter,
  PRODUCT_SECTIONS,
  readCatalog,
  readSkills,
  RECORD_KINDS,
  recordRef,
  REFERENCE,
  resolveTokens,
  tokenNote,
  walk,
  withTokenNote,
} from '../src/catalog.ts'
import { REPO_ROOT } from '../src/config.ts'
import { MADISON_TOOLS, WEB_FETCH_TOOL_ID } from '../src/tools.ts'
import { AGENT_WRITE_TOOLS } from '../src/agent-actions.ts'
import { readOverlay } from '../src/overlay.ts'
import { OWN_FILES, OWN_ROOT, ownFilesOnly } from './own-files.ts'

const TOKEN = 't'.repeat(32)
const A = 'a'.repeat(24)

function fixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'catalog-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const FILES = {
  '.claude/skills/google-ads-headlines/SKILL.md':
    '---\nname: google-ads-headlines\ntitle: Google Ads headlines\ngroup: Write\nargument-hint: the campaign and the landing page\ndescription: Write a responsive search ad: 15 headlines. Use when staff ask for headlines.\n---\n\n# x\n',
  '.claude/skills/finding-triage/SKILL.md':
    '---\nname: finding-triage\ndescription: Decide whether a finding matters.\nuser-invocable: false\n---\n',
  '.claude/skills/README.md': 'not a skill\n',
  '.claude/skills/Bad Name/SKILL.md': '---\nname: bad\ndescription: skipped\n---\n',
  'assets/INDEX.md':
    '# Assets\n\n## Brand\n\n| file | title | description |\n|---|---|---|\n| `assets/brand/logos/acme-logo.svg` | Logo | The wordmark, for light backgrounds |\n| `assets/brand/colors.md` | ignored for markdown | ignored |\n',
  'assets/brand/logos/acme-logo.svg': '<svg/>',
  'assets/brand/colors.md': '---\ntitle: Brand colours\ndescription: Palette with hex values and roles.\n---\n',
  'assets/copy/unlisted.png': 'x',
  'assets/copy/has space.png': 'x',
  'knowledge/INDEX.md': '---\ntitle: Knowledge index\ndescription: The router.\n---\n',
  'knowledge/business/icp.md': '---\ntitle: Ideal customer profile\ndescription: Who buys.\n---\n',
  'knowledge/data-sources/warehouse.md': '---\ntitle: Warehouse\ndescription: Ad metrics.\n---\n',
  'knowledge/no-frontmatter.md': '# nothing\n',
  'knowledge/products/gravel-bikes.md': `---\ntitle: Gravel bikes\ndescription: The gravel product.\n---\n\n# Gravel bikes\n\n${PRODUCT_SECTIONS.join('\n\ntext\n\n')}\n\n- none\n`,
  'knowledge/products/INDEX.md': '---\ntitle: Products\ndescription: The list of products.\n---\n',
  'knowledge/README.md': '---\ntitle: About\ndescription: skipped\n---\n',
}

test('frontmatter, first sentence and clipping', () => {
  assert.deepEqual(parseFrontmatter('---\nname: a\ntitle: "Data: where"\ndescription: One: two. Three.\n  continued: no\n---\nbody: x\n'), {
    name: 'a',
    title: 'Data: where',
    description: 'One: two. Three.',
  })
  assert.deepEqual(parseFrontmatter('# no frontmatter\nname: a\n'), {})
  assert.deepEqual(parseFrontmatter('---\nname: a\n'), {}, 'unterminated')
  assert.equal(
    firstSentence('Write a search ad: 15 headlines of at most 30 characters. Use when staff ask.'),
    'Write a search ad: 15 headlines of at most 30 characters.',
  )
  assert.equal(firstSentence('no full stop'), 'no full stop')
  const long = clip(`${'word '.repeat(60)}end`)
  assert.ok(long.length <= 200 && long.endsWith('…'), long)
  assert.deepEqual(parseAssetIndex('| file | title | description |\n|---|---|---|\n| `assets/a.png` | A | An a |\n| not a row |\n'), {
    'assets/a.png': { title: 'A', description: 'An a' },
  })
})

test('the catalog is read from the files: skills and tools as commands, assets, skills and knowledge as references', () => {
  const { root, cleanup } = fixture(FILES)
  try {
    const { commands, references } = readCatalog(root)
    assert.deepEqual(
      commands.map((c) => [c.group, c.name, c.kind]),
      [
        ['Tools', 'render_chart', 'tool'],
        ['Tools', 'create_routine', 'tool'],
        ['Tools', 'delete_alert', 'tool'],
        ['Tools', 'delete_chat', 'tool'],
        ['Tools', 'delete_routine', 'tool'],
        ['Tools', 'edit_alert', 'tool'],
        ['Tools', 'edit_routine', 'tool'],
        ['Tools', 'launch_chat', 'tool'],
        ['Tools', 'list_routines', 'tool'],
        ['Tools', 'propose_rule', 'tool'],
        // Sorted by title: "Read a web page".
        ['Tools', 'web_fetch', 'tool'],
        ['Tools', 'read_records', 'tool'],
        ['Tools', 'publish_report', 'tool'],
        ['Tools', 'sync_codebase', 'tool'],
        ['Write', 'google-ads-headlines', 'skill'],
      ],
    )
    assert.deepEqual(commands.at(-1), {
      name: 'google-ads-headlines',
      kind: 'skill',
      title: 'Google Ads headlines',
      group: 'Write',
      hint: 'the campaign and the landing page',
      description: 'Write a responsive search ad: 15 headlines.',
    })
    assert.deepEqual(
      references.map((r) => [r.group, r.ref, r.kind, r.mediaType]),
      [
        ['Brand', 'assets/brand/colors.md', 'asset', 'text/markdown'],
        ['Brand', 'assets/brand/logos/acme-logo.svg', 'asset', 'image/svg+xml'],
        ['Business', 'knowledge/business/icp.md', 'knowledge', null],
        ['Copy', 'assets/copy/unlisted.png', 'asset', 'image/png'],
        ['Data sources', 'knowledge/data-sources/warehouse.md', 'knowledge', null],
        ['Knowledge', 'knowledge/INDEX.md', 'knowledge', null],
        ['Products', 'products/gravel-bikes', 'product', null],
        ['Products', 'knowledge/products/INDEX.md', 'knowledge', null],
        ['Skills', 'skills/finding-triage', 'skill', null],
        ['Skills', 'skills/google-ads-headlines', 'skill', null],
      ],
    )
    const by = (ref: string) => references.find((r) => r.ref === ref)!
    assert.equal(by('assets/brand/colors.md').title, 'Brand colours', 'markdown describes itself')
    assert.deepEqual(
      [by('assets/brand/logos/acme-logo.svg').title, by('assets/brand/logos/acme-logo.svg').description],
      ['Logo', 'The wordmark, for light backgrounds'],
    )
    assert.deepEqual(
      [by('assets/copy/unlisted.png').title, by('assets/copy/unlisted.png').description],
      ['Unlisted', ''],
      'no row: the file name',
    )
    assert.equal(by('skills/finding-triage').title, 'Finding triage', 'not a command, still a reference')
    assert.deepEqual(readCatalog(join(root, 'nowhere')).references, [], 'a missing checkout is an empty catalog')
  } finally {
    cleanup()
  }
})

test('tokens: a command or a reference at the start or after whitespace, several per message, nothing outside the catalog', () => {
  const { root, cleanup } = fixture(FILES)
  try {
    const catalog = readCatalog(root)
    const names = (text: string) => {
      const picked = resolveTokens(text, catalog)
      return [picked.commands.map((c) => c.name), picked.references.map((r) => r.ref)]
    }
    assert.deepEqual(names('/google-ads-headlines for the pricing page'), [['google-ads-headlines'], []])
    assert.deepEqual(names('/google-ads-headlines'), [['google-ads-headlines'], []])
    assert.deepEqual(
      names('Routine scope\n- Accounts: Google 1234567890\n\n  /google-ads-headlines\n/render_chart weekly spend'),
      [['google-ads-headlines', 'render_chart'], []],
      'a routine prompt after its scope block',
    )
    assert.deepEqual(
      names('use /google-ads-headlines here, then /render_chart'),
      [['google-ads-headlines', 'render_chart'], []],
      'mid-line, more than one',
    )
    assert.deepEqual(names('see https://x.com/render_chart and a/render_chart'), [[], []], 'a command needs whitespace before it')
    assert.deepEqual(
      names('/google-ads-headlinesX and /admin/ads and /finding-triage'),
      [[], []],
      'longer word, a path, a skill that is not a command',
    )
    assert.deepEqual(
      names('match @assets/brand/colors.md, with @assets/brand/logos/acme-logo.svg.'),
      [[], ['assets/brand/colors.md', 'assets/brand/logos/acme-logo.svg']],
      'punctuation after a reference',
    )
    assert.deepEqual(
      names('@skills/finding-triage (@knowledge/business/icp.md)'),
      [[], ['skills/finding-triage']],
      'a reference needs whitespace before it',
    )
    assert.deepEqual(names('mail ana@example.com about @assets/nope.md and @skills/'), [[], []])
    assert.deepEqual(names('@assets/brand/colors.md @assets/brand/colors.md'), [[], ['assets/brand/colors.md']], 'once')

    assert.deepEqual(
      names('/google-ads-headlines @products/gravel-bikes in the us'),
      [['google-ads-headlines'], ['products/gravel-bikes']],
      'a skill aimed at a product',
    )
    assert.match(
      withTokenNote('research @products/gravel-bikes.', catalog),
      /- Reference @products\/gravel-bikes: the product "Gravel bikes"\. Read `knowledge\/products\/gravel-bikes\.md` first/,
    )
    assert.deepEqual(names('@products/nope @products/INDEX'), [[], []])

    assert.equal(tokenNote({ commands: [], references: [], records: [] }), null)
    assert.equal(withTokenNote('plain question', catalog), 'plain question')
    const text =
      '/google-ads-headlines\n/sync_codebase\nuse @assets/brand/colors.md @assets/brand/logos/acme-logo.svg @skills/finding-triage'
    const out = withTokenNote(text, catalog)
    assert.ok(out.endsWith(`\n\n${text}`), 'the message follows as typed')
    assert.ok(!out.startsWith('/'), 'never starts with a slash')
    assert.match(
      out,
      /- Command \/google-ads-headlines: the skill "Google Ads headlines"\. Read `\.claude\/skills\/google-ads-headlines\/SKILL\.md` and follow it/,
    )
    assert.match(out, /- Command \/sync_codebase: the tool `mcp__madison__sync_codebase`\. Use it/)
    assert.match(out, /- Reference @assets\/brand\/colors\.md: the file `assets\/brand\/colors\.md` \(Brand colours\)\. Read it/)
    assert.match(out, /- Reference @assets\/brand\/logos\/acme-logo\.svg: .*image\/svg\+xml\)\. Not text to read: The wordmark/)
    assert.match(
      out,
      /- Reference @skills\/finding-triage: the skill "Finding triage"\. Read `\.claude\/skills\/finding-triage\/SKILL\.md`/,
    )
  } finally {
    cleanup()
  }
})

test('record references: a known kind with a 24 hex id gets a note that says what it is, anything else is left alone', () => {
  const { root, cleanup } = fixture(FILES)
  try {
    const catalog = readCatalog(root)
    const B = 'b'.repeat(24)
    const refs = (text: string) => resolveTokens(text, catalog).records.map((r) => r.ref)
    assert.deepEqual(recordRef(`alert/${A}`), { ref: `alert/${A}`, kind: 'alert', id: A })
    assert.deepEqual(refs(`@alert/${A} what should we do?`), [`alert/${A}`])
    assert.deepEqual(
      refs(`compare @signal/${A}, @signal/${B}. and again @signal/${A}`),
      [`signal/${A}`, `signal/${B}`],
      'punctuation after it, once each',
    )
    assert.deepEqual(
      refs(`@alert/${A.slice(1)} @alert/${A}0 @alert/${A.toUpperCase()} @campaign/${A} @constructor/${A} (@alert/${A})`),
      [],
      'a short, long or uppercase id, an unknown kind, no whitespace before',
    )
    assert.deepEqual(refs(`@alert/${'g'.repeat(24)}`), [], 'only hex is an id')
    assert.deepEqual(
      resolveTokens(`@alert/${A}' OR 1=1`, catalog).records,
      [{ ref: `alert/${A}`, kind: 'alert', id: A }],
      'the token ends where an id cannot continue, so only hex reaches the note',
    )

    for (const [kind, what] of Object.entries(RECORD_KINDS)) {
      const out = withTokenNote(`@${kind}/${A} why?`, catalog)
      assert.ok(out.endsWith(`\n\n@${kind}/${A} why?`), 'the message follows as typed')
      assert.ok(
        out.includes(
          `- Reference @${kind}/${A}: ${what}, id \`${A}\`. This message is about that record: read it with \`mcp__madison__read_records\` (\`ref\`: \`${kind}/${A}\`) before you answer.`,
        ),
        kind,
      )
      assert.doesNotMatch(out, /SELECT/)
    }
    const mixed = withTokenNote(`/google-ads-headlines from @signal/${A} with @assets/brand/colors.md`, catalog)
    assert.match(mixed, /- Command \/google-ads-headlines: /)
    assert.match(mixed, /- Reference @assets\/brand\/colors\.md: the file/)
    assert.match(mixed, /- Reference @signal\/a{24}: a monitoring finding/)
  } finally {
    cleanup()
  }
})

test("file checks: frontmatter, named paths and a product file's sections", () => {
  const { root, cleanup } = fixture({
    ...FILES,
    'knowledge/ok.md': '---\ntitle: Ok\ndescription: Fine.\n---\nSee `knowledge/business/icp.md` and `assets/brand/`.\n',
    'knowledge/dangling.md': '---\ntitle: D\ndescription: Fine.\n---\nSee `knowledge/nope.md`.\n',
    'knowledge/long.md': `---\ntitle: L\ndescription: ${'x'.repeat(201)}\n---\n`,
    'knowledge/products/broken.md': '---\ntitle: Broken\ndescription: A product.\n---\n\n## What it is\n\ntext\n',
  })
  try {
    assert.deepEqual(
      namedPaths('`knowledge/a.md`, `assets/brand/` and `.claude/skills/x/SKILL.md`, not `apps/server/src/app.ts` or knowledge/b.md'),
      ['knowledge/a.md', 'assets/brand', '.claude/skills/x/SKILL.md'],
    )
    assert.equal(checkKnowledgeFile(root, 'knowledge/ok.md'), null)
    assert.match(checkKnowledgeFile(root, 'knowledge/gone.md')!, /is missing/)
    assert.match(checkKnowledgeFile(root, 'knowledge/no-frontmatter.md')!, /no frontmatter title/)
    assert.match(checkKnowledgeFile(root, 'knowledge/long.md')!, /over 200 characters/)
    assert.match(checkKnowledgeFile(root, 'knowledge/dangling.md')!, /names knowledge\/nope\.md, which does not exist/)
    assert.equal(checkProductFile(root, 'knowledge/products/gravel-bikes.md'), null)
    assert.equal(checkProductFile(root, 'knowledge/products/INDEX.md'), null, 'the index needs no sections')
    assert.match(checkProductFile(root, 'knowledge/products/broken.md')!, /the section "## Who it is for" is gone/)
  } finally {
    cleanup()
  }
})

test('GET /catalog needs the bearer; a message keeps its text in the event and reaches Claude with the note', async () => {
  const { root, cleanup } = fixture(FILES)
  try {
    const events: { type: string; payload: { text: string; note?: string; fromApp?: string } }[] = []
    const submitted: { text: string }[] = []
    const store = {
      getSession: () => ({ id: A, status: 'idle' }),
      getMessageSeq: () => null,
      append: (_id: string, type: string, payload: { text: string }) => (events.push({ type, payload }), { seq: events.length }),
      recordMessage: () => {},
      getChainPoint: () => null,
      forgetChainPoint: () => {},
      startedByPerson: () => false,
    }
    const manager = { submit: (_id: string, message: (typeof submitted)[number]) => submitted.push(message) }
    const app = createApp({
      cfg: { token: TOKEN, agentCwd: root, mcp: { servers: {}, skipped: {} } },
      store,
      manager,
      version: 't',
      log: () => {},
    } as unknown as Deps)
    const auth = { authorization: `Bearer ${TOKEN}` }

    assert.equal((await app.request('/catalog')).status, 401)
    const res = await app.request('/catalog', { headers: auth })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), readCatalog(root))

    const send = (text: string, n: number, more: object = {}) =>
      app.request(`/sessions/${A}/messages`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: String(n).repeat(24), text, userEmail: 'a@example.com', ...more }),
      })
    const typed = '/google-ads-headlines for @assets/brand/colors.md'
    assert.equal((await send(typed, 1)).status, 202)
    assert.equal((await send('what is /admin/ads and who is a@b.co?', 2)).status, 202)
    assert.deepEqual(
      events.map((e) => e.payload.text),
      [typed, 'what is /admin/ads and who is a@b.co?'],
      'events keep the text as typed',
    )
    const [first, second] = submitted.map((m) => m.text)
    assert.match(first!, /^\[Note from the Madison chat/)
    assert.ok(first!.endsWith(typed))
    assert.equal(second, 'what is /admin/ads and who is a@b.co?', 'nothing picked, nothing added')

    const note = '[Madison: the ad change "Shoes" is on the ad network.]'
    assert.equal((await send('Go on', 3, { note })).status, 202)
    assert.equal(submitted.at(-1)?.text, `${note}\n\nGo on`)
    assert.deepEqual([events[2]!.payload.text, events[2]!.payload.note], ['Go on', note])

    // The tokens of an app stand for nothing, and the event says who sent it.
    assert.equal((await send(typed, 4, { fromApp: 'Laptop' })).status, 202)
    assert.equal(submitted.at(-1)?.text, appMessageText('Laptop', typed))
    assert.deepEqual([events[3]!.payload.text, events[3]!.payload.fromApp], [typed, 'Laptop'])
  } finally {
    cleanup()
  }
})

// ---- the files that ship: what the menus, the router and the job prompts rely on. Two sets pass the same tests: this
// repo's own instructions, and `defaults/` with the templates of `examples/company` on top, as a new install sees them.

const UPPERCASE_OK = ['INDEX.md', 'README.md', 'FUTURE.md', 'SKILL.md']

const install = mkdtempSync(join(tmpdir(), 'install-'))
after(() => rmSync(install, { recursive: true, force: true }))

/** `examples/company` as a company folder, merged with `defaults/` by the overlay itself; the folder jobs and menus read. */
function newInstall(): string {
  const company = join(install, 'company')
  cpSync(join(REPO_ROOT, 'examples/company'), company, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', company, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-q', '-m', 'company')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  const overlay = readOverlay({ MADISON_COMPANY_DIR: company }, { codeDir: REPO_ROOT, worktreesDir: join(install, 'worktrees') })!
  overlay.refresh()
  return overlay.liveDir
}

test(
  'with the company folder, its prompt and skills replace the defaults of the same path, and the other defaults show',
  ownFilesOnly,
  () => {
    assert.notEqual(readFileSync(join(OWN_ROOT, 'CLAUDE.md'), 'utf8'), readFileSync(join(REPO_ROOT, 'defaults/CLAUDE.md'), 'utf8'))
    assert.equal(existsSync(join(OWN_ROOT, '.claude/skills/zernio/SKILL.md')), true, 'a skill that only the company has')
    assert.equal(existsSync(join(OWN_ROOT, 'knowledge/data-sources/zernio-mcp.md')), true, 'a default page the company has no copy of')
  },
)

for (const { layout, root, minProducts } of [
  ...(OWN_FILES ? [{ layout: 'company folder', root: OWN_ROOT, minProducts: 3 }] : []),
  { layout: 'new install', root: newInstall(), minProducts: 1 },
]) {
  const repo = (path: string) => join(root, path)
  const text = (path: string) => readFileSync(repo(path), 'utf8')
  const KNOWLEDGE = walk(root, 'knowledge')
  const ASSETS = walk(root, 'assets')

  test(`${layout}: the catalog is well formed and names every own tool`, () => {
    const { commands, references } = readCatalog(root)
    assert.deepEqual(
      commands
        .filter((c) => c.kind === 'tool')
        .map((c) => `mcp__madison__${c.name}`)
        .sort(),
      [...MADISON_TOOLS, WEB_FETCH_TOOL_ID, ...AGENT_WRITE_TOOLS].sort(),
    )
    for (const c of commands) {
      assert.match(c.name, COMMAND_NAME)
      assert.ok(c.title && c.group && c.description, `/${c.name} has a title, a group and a description`)
      assert.ok(c.description.length <= 200, `/${c.name} description`)
    }
    for (const r of references) {
      assert.match(r.ref, REFERENCE)
      assert.doesNotMatch(r.ref, /[.,;:)]$/, `@${r.ref} ends in punctuation the token rule strips`)
      assert.ok(r.title && r.group, `@${r.ref} has a title and a group`)
      assert.ok(r.description.length <= 200, `@${r.ref} description`)
    }
    assert.equal(new Set(commands.map((c) => c.name)).size, commands.length, 'command names are unique')
    assert.equal(new Set(references.map((r) => r.ref)).size, references.length, 'references are unique')
    assert.ok(commands.filter((c) => c.kind === 'skill').length >= 16)
    assert.ok(references.some((r) => r.kind === 'asset') && references.some((r) => r.kind === 'knowledge'))
  })

  test(`${layout}: every skill has its frontmatter and a line in the skills README`, () => {
    const readme = text('.claude/skills/README.md')
    for (const skill of readSkills(root)) {
      const fm = parseFrontmatter(text(`.claude/skills/${skill.name}/SKILL.md`))
      assert.equal(fm.name, skill.name, `${skill.name}: name matches its directory`)
      for (const key of ['title', 'group', 'description']) assert.ok(fm[key], `${skill.name}: ${key}`)
      assert.ok(readme.includes(`- \`${skill.name}\`:`), `${skill.name} is listed in .claude/skills/README.md`)
    }
  })

  test(`${layout}: knowledge and asset files carry frontmatter and lowercase names without spaces`, () => {
    for (const path of [...KNOWLEDGE, ...ASSETS]) {
      const name = path.slice(path.lastIndexOf('/') + 1)
      assert.match(path, REFERENCE, `${path}: no spaces or odd characters`)
      if (!UPPERCASE_OK.includes(name)) assert.equal(path, path.toLowerCase(), `${path}: lowercase`)
      if (!path.endsWith('.md')) continue
      const fm = parseFrontmatter(text(path))
      assert.ok(fm.title, `${path}: frontmatter title`)
      assert.ok(fm.description && fm.description.length <= 200, `${path}: frontmatter description of at most 200 characters`)
    }
  })

  test(`${layout}: every product file keeps its sections, is listed in the products index and is a reference`, () => {
    const products = KNOWLEDGE.filter((p) => /^knowledge\/products\/[a-z0-9][a-z0-9-]*\.md$/.test(p))
    assert.ok(products.length >= minProducts, 'knowledge/products/ holds the product files')
    const index = text('knowledge/products/INDEX.md')
    const refs = readCatalog(root)
      .references.filter((r) => r.kind === 'product')
      .map((r) => r.ref)
    for (const path of products) {
      assert.equal(checkProductFile(root, path), null)
      assert.ok(index.includes(`\`${path}\``), `${path} has a row in knowledge/products/INDEX.md`)
      assert.ok(refs.includes(`products/${path.slice('knowledge/products/'.length, -3)}`), `${path} is an @ reference`)
    }
    assert.equal(refs.length, products.length)
  })

  test(`${layout}: assets/INDEX.md lists every asset and nothing that is missing; no large binaries`, () => {
    const rows = parseAssetIndex(text('assets/INDEX.md'))
    const files = ASSETS.filter((p) => !['INDEX.md', 'README.md'].includes(p.slice(p.lastIndexOf('/') + 1)))
    for (const path of files) {
      assert.ok(rows[path], `${path} has a row in assets/INDEX.md`)
      assert.ok(statSync(repo(path)).size <= 300 * 1024, `${path} is over 300 KB: keep it out of git and list its URL`)
    }
    for (const path of Object.keys(rows)) assert.ok(existsSync(repo(path)), `assets/INDEX.md lists ${path}, which does not exist`)
  })

  test(`${layout}: paths named in the prompt, the indexes and the skills exist`, () => {
    const sources = [
      'CLAUDE.md',
      ...KNOWLEDGE.filter((p) => p.endsWith('.md') && !p.endsWith('FUTURE.md')),
      '.claude/skills/README.md',
      ...readSkills(root).map((s) => `.claude/skills/${s.name}/SKILL.md`),
    ]
    for (const source of sources) {
      for (const path of namedPaths(text(source))) assert.ok(existsSync(repo(path)), `${source} names ${path}, which does not exist`)
    }
    // CLAUDE.md imports exist, and the skills the router names are skills.
    for (const match of text('CLAUDE.md').matchAll(/^@(\S+)$/gm)) assert.ok(existsSync(repo(match[1]!)), `CLAUDE.md imports ${match[1]}`)
    const skills = new Set(readSkills(root).map((s) => s.name))
    const table = text('knowledge/INDEX.md').split('## Skills')[1]!.split('## ')[0]!
    const named = [...table.matchAll(/\| `([a-z0-9-]+)` \|/g)].map((m) => m[1]!)
    assert.ok(named.length >= 16, 'the router lists the skills')
    for (const name of named) assert.ok(skills.has(name), `knowledge/INDEX.md names the skill ${name}`)
    for (const name of skills) assert.ok(named.includes(name), `knowledge/INDEX.md does not list the skill ${name}`)
  })

  test(`${layout}: what every session loads stays small`, () => {
    const { paths, bytes } = alwaysLoaded((path) => readFileSync(repo(path), 'utf8'))
    assert.ok(
      bytes <= ALWAYS_LOADED_CAP,
      `always-loaded files are ${bytes} bytes (${paths.join(', ')}); move detail into files read on demand`,
    )
  })
}

test('new install: a section that a file points to (`x.md` › Section) is a heading of that file', () => {
  const root = join(install, 'worktrees-live')
  const files = ['CLAUDE.md', ...walk(root, 'knowledge'), ...walk(root, 'assets'), ...walk(root, '.claude/skills')].filter((path) =>
    path.endsWith('.md'),
  )
  const headings = new Map<string, string[]>()
  for (const path of files) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const found = [...readFileSync(join(root, path), 'utf8').matchAll(/^#{2,4} (.+)$/gm)].map((m) => m[1]!.split(/ \(|: /)[0]!)
    // A file is named with its whole path or only the end of it; files with one name (google-ads.md) count together.
    for (const key of new Set([path, path.replace(/^(knowledge|assets)\//, ''), name]))
      headings.set(key, [...(headings.get(key) ?? []), ...found])
  }
  let checked = 0
  for (const source of files) {
    for (const [, target, rest] of readFileSync(join(root, source), 'utf8').matchAll(/([\w./-]+\.md)`? › (?=([^\n]+))/g)) {
      const known = headings.get(target!)
      assert.ok(known, `${source} points to ${target}, which does not exist`)
      assert.ok(
        known.some((heading) => rest!.startsWith(heading)),
        `${source} points to ${target} › ${rest!.slice(0, 50)}, which is not a heading there`,
      )
      checked++
    }
  }
  assert.ok(checked > 50, `${checked} pointers read`)
})

test('new install: the skills that the job prompts read are there', () => {
  const prompts = readFileSync(join(REPO_ROOT, 'packages/jobs/src/index.ts'), 'utf8')
  const named = new Set([...prompts.matchAll(/\.claude\/skills\/([a-z0-9-]+)/g)].map((m) => m[1]!))
  const skills = readSkills(join(install, 'worktrees-live')).map((skill) => skill.name)
  assert.ok(named.size >= 3)
  for (const name of named) assert.ok(skills.includes(name), name)
})
