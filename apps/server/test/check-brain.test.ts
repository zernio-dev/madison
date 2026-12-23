// The company-brain skill (defaults/skills/company-brain/SKILL.md) and the check it tells a person to run
// (scripts/check-brain.mjs). The skill's write steps run here on a made-up company with a made-up website: the result must
// pass the check, keep workspace.id, and hold every unknown fact as an open question.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { REPO_ROOT } from '../src/config.ts'
import { mentions, openQuestions } from '../src/brain.ts'

const EXAMPLE = join(REPO_ROOT, 'examples/company')
const SKILL = join(REPO_ROOT, 'defaults/skills/company-brain/SKILL.md')
const CHECK = join(REPO_ROOT, 'scripts/check-brain.mjs')
const TODAY = '2026-12-16'

const work = mkdtempSync(join(tmpdir(), 'check-brain-'))
after(() => rmSync(work, { recursive: true, force: true }))

/** Paths (with `/`) of every file under `root`. */
function walk(root: string, dir = ''): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name
    return entry.isDirectory() ? walk(root, path) : [path]
  })
}

/** A made-up company's website: what the skill fetches. Every name and address is made up. */
const SITE: Record<string, string> = {
  'https://tidepool.example.com/':
    '<title>Tidepool Kites</title><h1>Kites for windy beaches</h1><p>Hand-sewn stunt kites, shipped from Portland since 2019.</p>',
  'https://tidepool.example.com/pricing': '<h2>Stunt kite</h2><p class="price">$89</p><p>Free shipping in the US.</p>',
}
/** The answers to the skill's questions: the target and the competitors are skipped. */
const ANSWERS = { name: 'Tidepool Kites', website: 'https://tidepool.example.com/', target: null, competitors: null }

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The skill's write steps, as SKILL.md describes them: every file filled from a source, or left with an open question. */
function writeLikeTheSkill(folder: string): void {
  const edit = (path: string, change: (text: string) => string) =>
    writeFileSync(join(folder, path), change(readFileSync(join(folder, path), 'utf8')))
  const home = SITE[ANSWERS.website]!
  const price = /class="price">([^<]+)</.exec(SITE['https://tidepool.example.com/pricing']!)![1]!

  // madison.yaml: the name and the site; the id and everything else stay.
  edit('madison.yaml', (t) => t.replace('name: Acme Bikes', `name: ${ANSWERS.name}`).replace('"*.example.com"', '"*.tidepool.example.com"'))
  // CLAUDE.md: the company in two sentences.
  edit('CLAUDE.md', (t) =>
    t.replace(
      'Not filled in yet. Ask staff, and record the answer here.',
      `${text(home).slice(ANSWERS.name.length + 1)} Website: ${ANSWERS.website}`,
    ),
  )
  // A product file from the template, with its row; the template and its row go.
  cpSync(join(folder, 'knowledge/products/example-product.md'), join(folder, 'knowledge/products/stunt-kite.md'))
  rmSync(join(folder, 'knowledge/products/example-product.md'))
  edit('knowledge/products/stunt-kite.md', (t) =>
    t
      .replace('title: Example product', 'title: Stunt kite')
      .replace(/description: .*/, 'description: The hand-sewn stunt kite, its price and pages.')
      .replace('# Example product', '# Stunt kite')
      .replace(/\n> Template.*\n/, '\n')
      .replace('One line, and the full table', `${price}, from ${ANSWERS.website}pricing on ${TODAY}. The full table`),
  )
  edit('knowledge/products/INDEX.md', (t) =>
    t.replace(/\| Example product .*\|\n/, '| Stunt kite | `knowledge/products/stunt-kite.md` | The hand-sewn stunt kite |\n'),
  )
  edit('knowledge/business/products-and-pricing.md', (t) =>
    t.replace(
      '| --------------- | ----- | -------- | ---------------- | ------- |\n',
      (row) => `${row}| Stunt kite | 89 | USD | one kite | ${TODAY} |\n`,
    ),
  )
  // Every other template: filled where a source has it, an open question where none does.
  const unknown: Record<string, string> = {
    'knowledge/business/goals-and-targets.md': 'What is the target cost per sale, and the monthly budget?',
    'knowledge/business/competitors.md': 'Which brands do buyers compare us with?',
  }
  for (const path of walk(folder).filter((p) => p.endsWith('.md'))) {
    edit(path, (t) => {
      if (!t.includes('\n> Template.')) return t
      const question = unknown[path] ?? 'Who on staff can confirm this file?'
      const filled = t.replace(/updated: .*/, `updated: ${TODAY}`).replace(/\n> Template.*\n/, '\n')
      return filled.includes('## Open questions for staff\n\n- none yet')
        ? filled.replace('## Open questions for staff\n\n- none yet', `## Open questions for staff\n\n- ${question}`)
        : `${filled.trimEnd()}\n\n## Open questions for staff\n\n- ${question}\n`
    })
  }
}

function builtBrain(name: string): string {
  const folder = join(work, name)
  cpSync(EXAMPLE, folder, { recursive: true })
  writeLikeTheSkill(folder)
  return folder
}

const check = (folder: string) => spawnSync(process.execPath, [CHECK, folder], { encoding: 'utf8', timeout: 60_000 })

test('the skill writes a brain that passes the check, keeps workspace.id and holds the unknown facts as open questions', () => {
  const folder = builtBrain('tidepool')
  const run = check(folder)
  assert.equal(run.status, 0, run.stdout + run.stderr)
  assert.match(run.stdout, /The brain passes\./)
  assert.match(run.stdout, /workspace: acme \(Tidepool Kites\)/)
  assert.doesNotMatch(run.stdout, /still the template|broken link/)
  assert.equal(run.stderr, '', 'no warning of Node reaches the person')

  const settings = parse(readFileSync(join(folder, 'madison.yaml'), 'utf8'))
  assert.equal(settings.workspace.id, parse(readFileSync(join(EXAMPLE, 'madison.yaml'), 'utf8')).workspace.id)
  assert.equal(settings.workspace.name, 'Tidepool Kites')
  assert.match(readFileSync(join(folder, 'CLAUDE.md'), 'utf8'), /Workspace id in Madison's database: `acme`/)

  const questions = (path: string) => openQuestions(readFileSync(join(folder, path), 'utf8'))
  assert.deepEqual(questions('knowledge/business/goals-and-targets.md'), ['What is the target cost per sale, and the monthly budget?'])
  assert.deepEqual(questions('knowledge/business/competitors.md'), ['Which brands do buyers compare us with?'])
  assert.ok(questions('assets/brand/colors.md').length > 0, 'a file without the section gets one')
  assert.match(run.stdout, /[1-9]\d* open questions for staff/)
  assert.ok(!existsSync(join(folder, 'knowledge/products/example-product.md')))
})

test('the check names a wrong madison.yaml, a missing file, a lost heading or import, a missing index row and a broken link', () => {
  const folder = builtBrain('broken')
  const edit = (path: string, change: (text: string) => string) =>
    writeFileSync(join(folder, path), change(readFileSync(join(folder, path), 'utf8')))
  edit('madison.yaml', (t) => t.replace('id: acme', 'id: Not An Id'))
  rmSync(join(folder, 'knowledge/business/icp.md'))
  // A second product copied from the template that kept its "never write an ad" line, and has no index row.
  writeFileSync(join(folder, 'knowledge/products/kite-bag.md'), readFileSync(join(EXAMPLE, 'knowledge/products/example-product.md')))
  edit('knowledge/business/brand-voice.md', (t) => `${t}\nSee @products/gone for the old voice.\n`)
  edit('knowledge/business/positioning-and-messaging.md', (t) => t.replace('## What to lead with, per audience', '## What to lead with'))
  edit('CLAUDE.md', (t) => t.replace('@knowledge/data-sources/INDEX.md\n', '').replace("Workspace id in Madison's database", 'Workspace'))
  const run = check(folder)
  assert.equal(run.status, 1, run.stdout + run.stderr)
  for (const problem of [
    /workspace\.id: must be lower-case letters/,
    /knowledge\/business\/icp\.md is missing/,
    /knowledge\/products\/INDEX\.md has no row for knowledge\/products\/kite-bag\.md/,
    /knowledge\/products\/kite-bag\.md still has the template's line/,
    /broken link in the Brain map: knowledge\/business\/brand-voice\.md names knowledge\/products\/gone\.md/,
    /positioning-and-messaging\.md: the heading "## What to lead with, per audience" is gone/,
    /CLAUDE\.md: the import @knowledge\/data-sources\/INDEX\.md is gone/,
    /CLAUDE\.md: the line "Workspace id in Madison's database/,
  ])
    assert.match(run.stdout, problem)
})

test('the check runs on the example as it ships, and says which files are still the template', () => {
  const run = check(EXAMPLE)
  assert.equal(run.status, 0, run.stdout + run.stderr)
  assert.match(run.stdout, /knowledge\/business\/company\.md is still the template/)
  assert.equal(check(join(work, 'no-such-folder')).status, 2)
})

test('the skill names every file of examples/company, and links only to files that a built brain has', () => {
  const skill = readFileSync(SKILL, 'utf8')
  for (const path of walk(EXAMPLE).filter((p) => p !== 'README.md')) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    assert.ok(skill.includes(`\`${path}\``) || skill.includes(`\`${name}\``), `SKILL.md names ${path}`)
  }
  // What the Brain map draws from the skill: each target is a file of defaults/ or of a built brain.
  const built = new Set(walk(builtBrain('links')))
  const shipped = (path: string) => existsSync(join(REPO_ROOT, 'defaults', path.replace(/^\.claude\//, '')))
  for (const path of mentions(skill, new Set(readdirSync(join(REPO_ROOT, 'defaults/skills')))))
    assert.ok(built.has(path) || shipped(path), `SKILL.md links to ${path}, which a built brain does not have`)
})
