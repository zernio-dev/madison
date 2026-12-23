// The `/` and `@` menus of a cloud chat list Madison's skills, tools and knowledge files from two files that the web app holds
// (cloud-skills.json and cloud-references.json in packages/core/madison/chat), and the Brain page shows the texts of the same files
// (own-files.json in packages/core/madison/brain): the app has no `defaults/` to read at run time. This keeps all three true to
// `defaults/` and to the tools that a cloud chat has.
// After a change of either: UPDATE_CLOUD_SKILLS=1 node --test test/cloud-skills.test.ts (in apps/server).

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CHAT_TOOLS } from '@madison/chat-tools'
import { brainToAgent } from '../src/agent-paths.ts'
import { fitDefaults } from '../src/agent-texts.ts'
import { readCatalog } from '../src/catalog.ts'

const DEFAULTS = fileURLToPath(new URL('../../../defaults', import.meta.url))
const FILE = fileURLToPath(new URL('../../../packages/core/madison/chat/cloud-skills.json', import.meta.url))
const REFERENCES = fileURLToPath(new URL('../../../packages/core/madison/chat/cloud-references.json', import.meta.url))
const OWN_FILES = fileURLToPath(new URL('../../../packages/core/madison/brain/own-files.json', import.meta.url))

test("the cloud's menus are the default skills and files, fitted to the tools of a cloud chat, and those tools", () => {
  const defaults = new Map(
    readdirSync(DEFAULTS, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path.slice(DEFAULTS.length + 1), readFileSync(path, 'utf8')] as const),
  )
  const root = mkdtempSync(join(tmpdir(), 'madison-cloud-skills-'))
  try {
    const own: Record<string, string> = {}
    for (const [path, text] of [...fitDefaults(defaults, CHAT_TOOLS)].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const inFolder = brainToAgent(path)
      if (inFolder === null) continue
      own[path] = text
      const target = join(root, inFolder)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, text)
    }
    const catalog = readCatalog(root)
    const skills = catalog.commands.filter(({ kind, name }) => kind === 'skill' || (CHAT_TOOLS as readonly string[]).includes(name))
    const references = catalog.references.filter(({ kind }) => kind !== 'skill')
    if (process.env.UPDATE_CLOUD_SKILLS) {
      writeFileSync(FILE, `${JSON.stringify(skills, null, 2)}\n`)
      writeFileSync(REFERENCES, `${JSON.stringify(references, null, 2)}\n`)
      writeFileSync(OWN_FILES, `${JSON.stringify(own, null, 2)}\n`)
    }
    assert.ok(skills.length > 10)
    assert.deepEqual(JSON.parse(readFileSync(FILE, 'utf8')), skills)
    assert.ok(references.length > 3)
    assert.deepEqual(JSON.parse(readFileSync(REFERENCES, 'utf8')), references)
    assert.ok(Object.keys(own).length > 30)
    assert.deepEqual(JSON.parse(readFileSync(OWN_FILES, 'utf8')), own)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
