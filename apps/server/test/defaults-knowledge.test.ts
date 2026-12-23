// The public defaults (defaults/knowledge) tell the agent what it can do. They must name every tool of Madison's own that a
// self-hosted install offers, and must not tell the agent that a thing it has a tool for is impossible.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildPrompt, TASKS } from '@madison/jobs'
import { AGENT_READ_TOOLS, AGENT_WRITE_TOOLS } from '../src/agent-actions.ts'
import { REPO_ROOT } from '../src/config.ts'
import { ZERNIO_V2_GATEWAY, zernioDecision } from '../src/guard.ts'
import { MCP_SERVERS_FILE } from '../src/mcp.ts'
import { MADISON_SERVER, MADISON_TOOLS, WEB_FETCH_TOOL_ID } from '../src/tools.ts'
import { ZERNIO_V2_ASK_WRITES, ZERNIO_V2_READS, ZERNIO_V2_REFUSED_WRITES, ZERNIO_V2_STAGEABLE_WRITES } from '../src/zernio-v2-operations.ts'

const read = (path: string) => readFileSync(join(REPO_ROOT, 'defaults/knowledge', path), 'utf8')
const shortName = (tool: string) => tool.replace(`mcp__${MADISON_SERVER}__`, '')

test("tools.md names every tool of Madison's own", () => {
  const tools = read('tools.md')
  const offered = [...MADISON_TOOLS, ...AGENT_WRITE_TOOLS].map(shortName)
  assert.ok(offered.includes('propose_rule'))
  assert.deepEqual(
    offered.filter((name) => !tools.includes(`\`${name}\``)),
    [],
  )
})

test('capabilities.md sends a request for a rule to propose_rule, not away from Madison', () => {
  const capabilities = read('capabilities.md')
  assert.doesNotMatch(capabilities, /makes no rule/i)
  const row = capabilities.split('\n').find((line) => line.startsWith('| An alert or a rule on the ads'))
  assert.ok(row)
  assert.match(row, /`propose_rule`/)
})

// Every tool that a text for the model names must be one that the product has: a skill that sends the model to a tool that no install has
// makes it promise what it cannot do. The texts: the defaults, the templates of a company folder and the prompts of the jobs.

const OPERATIONS = new Set([
  ...ZERNIO_V2_READS,
  ...ZERNIO_V2_ASK_WRITES,
  ...ZERNIO_V2_STAGEABLE_WRITES,
  ...Object.values(ZERNIO_V2_REFUSED_WRITES).flat(),
])
/** The tools of Zernio's MCP server that are no operation, by the names the texts use. */
const SERVER_TOOLS = ['call_operation', 'search_operations', 'docs_search', 'support_ask']
/** The tools of Claude Code that the texts name. */
const CLI_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch', 'AskUserQuestion', 'ExitPlanMode', 'Skill']
const VERB =
  /^(?:add|apply|approve|browse|change|confirm|create|delete|download|edit|execute|fetch|find|generate|get|import|launch|list|lookup|pause|propose|publish|query|read|release|remove|render|replace|restage|run|search|send|start|stop|sync|update|upload|validate|web)(?=[A-Z_])/
/** Names of that shape that are no tool: fields and rows of Google and Zernio that the recipes quote. */
const NO_TOOL = new Set(['change_event', 'search_term_view', 'updatedSince', 'download_failed', 'import_failed'])
/** Madison's own staged changes: she withdraws one or stages it again (`zernioDecision`). */
const OWN_STAGED = ['deleteAdChange', 'restageAdChange']
/** Operations of Zernio that zernio-mcp.md names because the service refuses them (`zernioDecision`). */
const REFUSED = [
  'updateAdChange',
  'confirmAdChange',
  'createTrackingEvents',
  'launchCreatorCampaignAds',
  'approveAutomationApproval',
  'createWonDealBackfill',
  'createAudienceSync',
  'createConversions',
  'createLead',
  'updateLead',
  'updateAdIdentity',
  'createStoreCatalogSync',
  'runStoreCatalogSync',
  'createComment',
  'createCommentReply',
  'createCommentPrivateReply',
  'updateComment',
  'deleteComment',
]

function textsForTheModel(): Map<string, string> {
  const texts = new Map<string, string>()
  for (const root of ['defaults', 'examples/company'])
    for (const entry of readdirSync(join(REPO_ROOT, root), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const path = join(entry.parentPath, entry.name)
      texts.set(path.slice(REPO_ROOT.length + 1), readFileSync(path, 'utf8'))
    }
  for (const [kind, task] of Object.entries(TASKS))
    for (const platform of ['google', 'meta'])
      texts.set(`the prompt of ${kind} on ${platform}`, buildPrompt({ kind, job: { params: {} }, task, data: { account: { platform } } }))
  return texts
}

/** The names in `text` that look like a tool and are none of the product's. */
function unknownTools(text: string): string[] {
  const own = new Set([...MADISON_TOOLS, ...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS, WEB_FETCH_TOOL_ID].map(shortName))
  const known = (name: string) =>
    own.has(name) || OPERATIONS.has(name) || SERVER_TOOLS.includes(name) || NO_TOOL.has(name) || [...OWN_STAGED, ...REFUSED].includes(name)
  const found: string[] = []
  for (const [full, server, tool] of text.matchAll(/mcp__([a-z0-9-]+(?:_[a-z0-9-]+)*)__(\w*)/gi))
    if (
      server === 'zernio' ? tool && !OPERATIONS.has(tool) && !SERVER_TOOLS.includes(tool) : server !== 'madison' || (tool && !own.has(tool))
    )
      found.push(full)
  for (const [, name] of text.matchAll(/`([A-Za-z_]+)(?:\([^`]*\))?`/g)) if (VERB.test(name!) && !known(name!)) found.push(name!)
  return found
}

test('every tool that a skill, a knowledge file or a prompt names is one that the product has', () => {
  const texts = textsForTheModel()
  assert.ok(texts.size > 40, 'the texts are read')
  assert.deepEqual(
    [...texts].flatMap(([path, text]) => unknownTools(text).map((name) => `${path}: ${name}`)),
    [],
  )
  const decided = (name: string) => zernioDecision(ZERNIO_V2_GATEWAY, { operation_id: name, arguments: {} }).behavior
  for (const name of OWN_STAGED) assert.equal(decided(name), 'allow', name)
  for (const name of REFUSED) assert.equal(decided(name), 'deny', name)
  // The check finds what it is for.
  assert.deepEqual(
    unknownTools('Use `mcp__research__overview`, `listEverything`, `execute_query({ sql })`, `listAdAccounts` and `web_fetch`.'),
    ['mcp__research__overview', 'listEverything', 'execute_query'],
  )
})

test("tools.md has a row only for tools that exist, and Zernio's is the only server", () => {
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(MCP_SERVERS_FILE, 'utf8'))), ['zernio'])
  const own = [...MADISON_TOOLS, ...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS, WEB_FETCH_TOOL_ID].map(shortName)
  const named = read('tools.md')
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => [...line.split('|')[1]!.matchAll(/`(\w+)`/g)].map(([, name]) => name!))
  assert.ok(named.length > 20)
  assert.deepEqual(
    named.filter((name) => !own.includes(name) && !CLI_TOOLS.includes(name)),
    [],
  )
})

test("no text sends the model to Madison's own database, which no tool reads, or to a file that is not there", () => {
  const texts = textsForTheModel()
  const files = new Set([...texts.keys()].map((path) => path.split('/').at(-1)!))
  for (const [path, text] of texts) {
    assert.deepEqual(text.match(/\bmadison_(?:events|findings|sweeps|state|feed_items|campaign_\w+|keyword_\w+)\b/g), null, path)
    const recipes = [...text.matchAll(/\b([a-z-]+\.md) ›/g)].map(([, file]) => file!)
    assert.deepEqual(
      recipes.filter((file) => !files.has(file)),
      [],
      path,
    )
  }
})
