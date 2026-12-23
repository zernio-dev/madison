import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createApp, type Deps } from '../src/app.ts'
import { ALWAYS_LOADED_CAP, masterImports } from '../src/always-loaded.ts'
import { buildBrain, isStarter, mentions, openQuestions, parseLearnings } from '../src/brain.ts'
import { OWN_ROOT } from './own-files.ts'
import type { JobTask } from '../src/job-prompts.ts'

const TOKEN = 't'.repeat(32)

function fixture(files: Record<string, string>, git = true) {
  const root = mkdtempSync(join(tmpdir(), 'brain-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  if (git) {
    const run = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
    run('init', '-q')
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.')
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first')
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const FILES = {
  'CLAUDE.md': '# Madison\n\nSee `knowledge/business/icp.md`.\n\n@knowledge/guidelines.md\n',
  'knowledge/guidelines.md':
    '---\ntitle: Guidelines\ndescription: How to act.\n---\n\nUse the `ad-copy` skill. Missing: `knowledge/gone.md`.\n',
  'knowledge/business/icp.md':
    '---\ntitle: ICP\ndescription: Who buys.\nupdated: 2026-10-01\n---\n\nFor gravel see @products/gravel-bikes.\n\n## Open questions for staff\n\n- Which markets first?\n- Annual plans:\n  worth it?\n\n## Next\n\n- not a question\n',
  'knowledge/products/gravel-bikes.md': '---\ntitle: Gravel bikes\ndescription: The product.\n---\n\nLogo: `assets/brand/logo.svg`.\n',
  'knowledge/products/INDEX.md': '---\ntitle: Products\ndescription: List.\n---\n',
  'knowledge/learnings.md':
    '---\ntitle: Learnings\ndescription: Log.\n---\n\n| date | who | learning | kind | recorded in |\n|---|---|---|---|---|\n| 2026-11-03 | Leo | Rain cuts weekend sales. | business fact | `knowledge/business/icp.md` › Signs; `knowledge/guidelines.md` |\n',
  'assets/INDEX.md': '| file | title | description |\n|---|---|---|\n| `assets/brand/logo.svg` | Logo | The wordmark |\n',
  'assets/brand/logo.svg': '<svg/>',
  '.claude/skills/ad-copy/SKILL.md':
    '---\nname: ad-copy\ntitle: Ad copy\ngroup: Write\ndescription: Write ad copy. More.\n---\n\nRead `knowledge/business/icp.md` and `references/techniques.md`.\n',
  '.claude/skills/ad-copy/references/techniques.md': 'Brand: `assets/brand/logo.svg`.\n',
  '.claude/skills/ad-copy/check.py': 'print(1)\n',
}

const TASKS = {
  'daily-review': {
    task: ['First read `.claude/skills/ad-copy/SKILL.md`.'],
    maxToolCalls: 1,
    tools: [{ tool: 'x', use: 'y', doc: 'knowledge/business/icp.md' }],
  },
} as unknown as Record<string, JobTask>

test('mentions: paths, chat references and skill names; folders and placeholders left out', () => {
  const skills = new Set(['ad-copy', 'charts'])
  const text =
    'Read `knowledge/a.md`, then knowledge/products/ and `.claude/skills/<name>/SKILL.md`. See @products/x, @skills/charts, the `ad-copy` skill, assets/b.png. Also `.claude/skills/ad-copy/references/t.md` and `zernio`.'
  assert.deepEqual(mentions(text, skills).sort(), [
    '.claude/skills/ad-copy/SKILL.md',
    '.claude/skills/charts/SKILL.md',
    'assets/b.png',
    'knowledge/a.md',
    'knowledge/products/x.md',
  ])
})

test('isStarter: true while CLAUDE.md does not describe the company and company.md is missing or the template', () => {
  const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  const folder = (files: Record<string, string>) => (path: string) => files[path] ?? ''
  const example = {
    'CLAUDE.md': repo('examples/company/CLAUDE.md'),
    'knowledge/business/company.md': repo('examples/company/knowledge/business/company.md'),
  }
  assert.equal(isStarter(folder(example)), true, 'the example as it ships')
  assert.equal(isStarter(folder({ 'CLAUDE.md': repo('defaults/CLAUDE.md') })), true, 'no company folder: the default prompt')
  assert.equal(isStarter(folder({})), false, 'no CLAUDE.md at all is no Madison brain to build')
  const described = example['CLAUDE.md'].replace('Not filled in yet. Ask staff, and record the answer here.', 'We sell kites.')
  assert.equal(isStarter(folder({ ...example, 'CLAUDE.md': described })), false, 'CLAUDE.md describes the company')
  const filled = example['knowledge/business/company.md'].replace(/\n> Template.*\n/, '\n')
  assert.equal(isStarter(folder({ ...example, 'knowledge/business/company.md': filled })), false, 'company.md is filled in')
  // "Not filled in yet." under another heading does not count.
  assert.equal(isStarter(folder({ 'CLAUDE.md': '# M\n\n## The company\n\nKites.\n\n## Ad accounts\n\nNot filled in yet.\n' })), false)
})

test('openQuestions, parseLearnings and masterImports read the files as written', () => {
  assert.deepEqual(openQuestions(FILES['knowledge/business/icp.md']), ['Which markets first?', 'Annual plans: worth it?'])
  assert.deepEqual(openQuestions('# none\n'), [])
  assert.deepEqual(parseLearnings(FILES['knowledge/learnings.md']), [
    {
      date: '2026-11-03',
      who: 'Leo',
      learning: 'Rain cuts weekend sales.',
      kind: 'business fact',
      files: ['knowledge/business/icp.md', 'knowledge/guidelines.md'],
    },
  ])
  assert.deepEqual(masterImports(FILES['CLAUDE.md']), ['knowledge/guidelines.md'])
})

test('buildBrain: nodes by kind, edges by kind, broken links, learnings and commits', () => {
  const { root, cleanup } = fixture(FILES)
  try {
    const brain = buildBrain(root, TASKS)
    const node = (id: string) => brain.nodes.find((n) => n.id === id)!
    const edge = (from: string, to: string) => brain.edges.find((e) => e.from === from && e.to === to)
    assert.match(brain.head!.sha, /^[0-9a-f]{12}$/)
    assert.equal(brain.alwaysLoaded.cap, ALWAYS_LOADED_CAP)
    assert.equal(brain.starter, false, 'its CLAUDE.md has no company section to fill in')
    assert.equal(brain.alwaysLoaded.bytes, FILES['CLAUDE.md'].length + FILES['knowledge/guidelines.md'].length)

    assert.equal(node('CLAUDE.md').kind, 'core')
    assert.equal(node('knowledge/guidelines.md').kind, 'core')
    assert.equal(node('knowledge/business/icp.md').kind, 'knowledge')
    assert.equal(node('knowledge/business/icp.md').group, 'Business')
    assert.equal(node('knowledge/business/icp.md').updated, '2026-10-01')
    assert.equal(node('knowledge/products/gravel-bikes.md').ref, 'products/gravel-bikes')
    assert.equal(node('knowledge/products/INDEX.md').kind, 'knowledge')
    assert.equal(node('assets/brand/logo.svg').title, 'Logo')
    assert.equal(node('.claude/skills/ad-copy/SKILL.md').ref, 'skills/ad-copy')
    assert.equal(
      node('.claude/skills/ad-copy/SKILL.md').bytes,
      FILES['.claude/skills/ad-copy/SKILL.md'].length +
        FILES['.claude/skills/ad-copy/references/techniques.md'].length +
        FILES['.claude/skills/ad-copy/check.py'].length,
    )
    assert.equal(node('job/daily-review').title, 'Daily brief')
    assert.equal(node('knowledge/business/icp.md').lastCommit!.subject, 'first')
    assert.equal(node('knowledge/business/icp.md').openQuestions.length, 2)
    assert.deepEqual(
      node('knowledge/guidelines.md').learnings.map((l) => l.learning),
      ['Rain cuts weekend sales.'],
    )

    assert.equal(edge('CLAUDE.md', 'knowledge/guidelines.md')!.kind, 'imports')
    assert.equal(edge('CLAUDE.md', 'knowledge/business/icp.md')!.kind, 'mentions')
    assert.ok(edge('knowledge/guidelines.md', '.claude/skills/ad-copy/SKILL.md'))
    assert.ok(edge('knowledge/business/icp.md', 'knowledge/products/gravel-bikes.md'), '@products reference')
    assert.ok(edge('.claude/skills/ad-copy/SKILL.md', 'assets/brand/logo.svg'), "a mention in a skill reference file is the skill's")
    assert.deepEqual(edge('knowledge/guidelines.md', 'knowledge/gone.md'), {
      from: 'knowledge/guidelines.md',
      to: 'knowledge/gone.md',
      kind: 'mentions',
      broken: true,
    })
    assert.equal(edge('job/daily-review', '.claude/skills/ad-copy/SKILL.md')!.kind, 'reads')
    assert.equal(edge('job/daily-review', 'knowledge/business/icp.md')!.kind, 'reads', 'the doc of a job tool')
    assert.ok(!brain.edges.some((e) => e.kind === 'writes'), 'a job writes no file')
    assert.equal(edge('job/daily-review', 'knowledge/products/INDEX.md'), undefined)
    assert.equal(brain.edges.filter((e) => e.broken).length, 1)
    assert.equal(new Set(brain.edges.map((e) => `${e.from} ${e.to}`)).size, brain.edges.length, 'no duplicate edges')
  } finally {
    cleanup()
  }
})

test('buildBrain without git: no head, no commits', () => {
  const { root, cleanup } = fixture(FILES, false)
  try {
    const brain = buildBrain(root, TASKS)
    assert.equal(brain.head, null)
    assert.ok(brain.nodes.every((n) => n.lastCommit === null))
  } finally {
    cleanup()
  }
})

test('GET /brain needs the bearer and returns the map', async () => {
  const { root, cleanup } = fixture(FILES)
  try {
    const app = createApp({ cfg: { token: TOKEN, agentCwd: root }, version: 't', log: () => {} } as unknown as Deps)
    assert.equal((await app.request('/brain')).status, 401)
    const res = await app.request('/brain', { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(res.status, 200)
    const body = (await res.json()) as { nodes: { id: string }[]; edges: unknown[] }
    assert.ok(
      body.nodes.some((n) => n.id === 'job/hourly-triage'),
      'the real job kinds',
    )
    assert.ok(body.edges.length > 0)
  } finally {
    cleanup()
  }
})

test('repo: every job reads its skill, every skill and the master prompt are on the map', () => {
  const brain = buildBrain(OWN_ROOT)
  const ids = new Set(brain.nodes.map((n) => n.id))
  assert.ok(ids.has('CLAUDE.md'))
  for (const job of brain.nodes.filter((n) => n.kind === 'job')) {
    assert.ok(
      brain.edges.some((e) => e.from === job.id && e.kind === 'reads' && e.to.endsWith('/SKILL.md')),
      `${job.id} reads no skill`,
    )
  }
  for (const e of brain.edges) if (!e.broken) assert.ok(ids.has(e.to), `${e.from} → ${e.to} is not a node`)
})

test('a skill named in words is found, and a long text of dashes takes little time', () => {
  assert.deepEqual(mentions('Use the keyword-research skill.', new Set(['keyword-research'])), ['.claude/skills/keyword-research/SKILL.md'])
  const begin = process.cpuUsage()
  mentions('a-'.repeat(200_000), new Set(['keyword-research']))
  const { user, system } = process.cpuUsage(begin)
  assert.ok((user + system) / 1000 < 2000)
})
