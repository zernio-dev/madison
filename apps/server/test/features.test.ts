import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentActionTools } from '../src/agent-actions.ts'
import { buildBrain } from '../src/brain.ts'
import { readCatalog } from '../src/catalog.ts'
import { skillOffered } from '../src/features.ts'
import { MADISON_TOOLS, madisonServer } from '../src/tools.ts'
import { Store } from '../src/store.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Runs `body` with MADISON_AUTH set to `value` (or unset), and puts the old value back. */
function withAuth<T>(value: string | undefined, body: () => T): T {
  const before = process.env.MADISON_AUTH
  if (value === undefined) delete process.env.MADISON_AUTH
  else process.env.MADISON_AUTH = value
  try {
    return body()
  } finally {
    if (before === undefined) delete process.env.MADISON_AUTH
    else process.env.MADISON_AUTH = before
  }
}

test('the menus do not list the skill of the removed proposals feature; every other skill is listed', () => {
  assert.equal(skillOffered('campaign-proposals'), false)
  assert.equal(skillOffered('google-ads'), true)
  assert.equal(skillOffered('keyword-audit'), true)
})

test('the chat may call and is served propose_rule on both installs', () => {
  const ctx = { sessionId: 's', store: new Store(':memory:'), target: null, append: () => undefined } as unknown as Parameters<
    typeof madisonServer
  >[0]
  assert.ok(MADISON_TOOLS.includes('mcp__madison__propose_rule'))
  // web_fetch asks on a card when cards are on, as Claude Code's own WebFetch.
  assert.ok(!MADISON_TOOLS.includes('mcp__madison__web_fetch'))
  const served = (auth: string | undefined) =>
    withAuth(auth, () =>
      Object.keys((madisonServer(ctx) as unknown as { instance: { _registeredTools: Record<string, unknown> } }).instance._registeredTools),
    )
  assert.ok(served(undefined).includes('propose_rule'))
  assert.ok(served('local').includes('propose_rule'))
})

test('the chat has no create_proposal tool on any install', () => {
  const store = new Store(':memory:')
  const ctx = { sessionId: 's', store, target: null }
  const names = (auth: string | undefined) => withAuth(auth, () => agentActionTools(ctx).map((t) => t.name))
  assert.ok(!names(undefined).includes('create_proposal'))
  assert.ok(!names('local').includes('create_proposal'))
  assert.deepEqual(names('local'), names(undefined))
})

test('the menus list neither create_proposal nor the campaign-proposals skill, and propose_rule on every install', () => {
  const root = mkdtempSync(join(tmpdir(), 'features-'))
  try {
    const skill = join(root, '.claude/skills/campaign-proposals')
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: campaign-proposals\ndescription: Turn what shipped into proposals.\n---\n')
    const commandNames = (auth: string | undefined) => withAuth(auth, () => readCatalog(root).commands.map((c) => c.name))
    assert.ok(!commandNames(undefined).includes('campaign-proposals'))
    assert.ok(!commandNames(undefined).includes('create_proposal'))
    assert.ok(!commandNames('local').includes('campaign-proposals'))
    assert.ok(!commandNames('local').includes('create_proposal'))
    assert.ok(commandNames(undefined).includes('propose_rule'))
    assert.ok(commandNames('local').includes('propose_rule'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the brain map has no proposals job on any install', () => {
  const root = mkdtempSync(join(tmpdir(), 'features-brain-'))
  try {
    const kinds = (auth: string | undefined) =>
      withAuth(auth, () =>
        buildBrain(root)
          .nodes.filter((n) => n.kind === 'job')
          .map((n) => n.id),
      )
    assert.ok(!kinds(undefined).includes('job/proposals'))
    assert.ok(!kinds('local').includes('job/proposals'))
    assert.ok(kinds('local').includes('job/daily-review'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
