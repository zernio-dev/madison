// Claims of the docs that the code can check: a path that must exist, a limit that must be the constant's, a button that must
// be on a page, a route that must do what the doc says. Each one was wrong once.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../src/config.ts'
import { ALWAYS_LOADED_CAP } from '../src/always-loaded.ts'
import { appChatRefusal } from '../src/app-chats.ts'
import type { Store } from '../src/store.ts'

const read = (path: string) => readFileSync(join(REPO_ROOT, path), 'utf8')

/** The text of every .ts and .tsx file of the web app's pages and components. */
function webSources(): string {
  const walk = (dir: string): string[] =>
    readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__tests__' ? [] : walk(path)
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [read(path)] : []
    })
  return [...walk('apps/web/app'), ...walk('apps/web/components')].join('\n')
}

test('building-on-zernio.md names only paths that are in the repository', () => {
  const doc = read('docs/internals/building-on-zernio.md')
  const paths = [...doc.matchAll(/`((?:apps|packages|defaults|scripts|examples)\/[^`\s]+)`/g)].map((m) => (m[1] ?? '').replace(/\/$/, ''))
  assert.ok(paths.includes('apps/scheduler/src/sync-rules.ts'))
  assert.deepEqual(
    // git, not the disk: on GitHub a job has only the files of its area.
    paths.filter((path) => execFileSync('git', ['ls-files', '--', path], { cwd: REPO_ROOT, encoding: 'utf8' }) === ''),
    [],
  )
  assert.doesNotMatch(doc, /not in this repository/)
})

test('agent-api.md gives the always-loaded cap of always-loaded.ts', () => {
  const doc = read('docs/internals/agent-api.md')
  const cap = `${Math.floor(ALWAYS_LOADED_CAP / 1000)} ${String(ALWAYS_LOADED_CAP % 1000).padStart(3, '0')} bytes`
  const lines = doc.split('\n').filter((line) => /ALWAYS_LOADED_CAP|alwaysLoaded/.test(line) && /\d+ ?(KB|bytes)/.test(line))
  assert.ok(lines.length > 0)
  for (const line of lines) assert.ok(line.includes(cap), `not ${cap}: ${line.trim().slice(0, 120)}`)
})

test('agent-api.md: a DELETE of a session keeps its worktree unless it purges', () => {
  const doc = read('docs/internals/agent-api.md')
  const claims = doc.split('\n').filter((line) => line.includes('DELETE /sessions/:id') && /removes the worktree/.test(line))
  for (const line of claims) assert.match(line, /purge=true/, line.trim())
})

test('the docs and the setup script do not say that the page has no field for the Claude login', () => {
  // The first page and Settings take an Anthropic API key on a Docker install.
  assert.match(read('apps/web/app/(app)/setup/Connections.tsx'), /<AnthropicKeyPanel /)
  for (const path of [
    'AGENTS.md',
    'scripts/setup',
    'README.md',
    'docs/user/self-hosting.md',
    'apps/web/app/(app)/setup/connection-text.ts',
  ]) {
    assert.doesNotMatch(read(path), /(web app|page) has no field for (it|the login)/i, path)
  }
})

test('every button that .env.schema and self-hosting.md name in quotes is on a page', () => {
  const web = webSources()
  const named = ['packages/config/.env.schema', 'docs/user/self-hosting.md'].flatMap((path) =>
    [...read(path).matchAll(/"([^"\n]{3,60})" (?:button|buttons)\b/g)].map((m) => m[1] ?? ''),
  )
  assert.ok(named.length > 0)
  for (const label of named) {
    // `…` and `/` stand for the part that changes: "Run the … checks now" is `Run the ${…} checks now`.
    const pattern = label
      .split(/…|\s\/\s|hourly \/ daily \/ weekly/)
      .map((part) => part.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.{1,60}')
    assert.match(web, new RegExp(pattern), `no button "${label}" in apps/web`)
  }
})

const APP_DOC = 'docs/user/connect-an-app.md'

test('connect-an-app.md is in the list of the docs, and names the switch and the buttons that there are', () => {
  const doc = read(APP_DOC)
  assert.match(read('docs/README.md'), /\]\(user\/connect-an-app\.md\)/)
  assert.match(doc, /`MADISON_MCP_ADDRESS=true`/)
  assert.match(read('packages/config/.env.schema'), /^MADISON_MCP_ADDRESS=/m)
  // Only these two files: a word such as Remove is on many pages.
  const panel = ['AppKeysPanel', 'AppKeyDrawer'].map((name) => read(`apps/web/app/(app)/settings/${name}.tsx`)).join('\n')
  for (const label of ['Connect an app', 'New key', 'Create key', 'Command for Claude Code', 'Address', 'Key', 'Done', 'Remove']) {
    assert.ok(doc.includes(`**${label}**`), label)
    assert.match(panel, new RegExp(`(["'>]|^\\s*)${label}(["'<]|\\s*$)`, 'm'), `no "${label}" in the panel`)
  }
  assert.match(panel, /window\.location\.origin\}\/mcp`/)
})

test('connect-an-app.md names each tool of the MCP address, and its limits', () => {
  const doc = read(APP_DOC)
  const inDoc = [...doc.matchAll(/^\| `(\w+)`/gm)].map((m) => m[1])
  const inCode = [...read('apps/web/libs/mcp/tools.ts').matchAll(/^ {4}name: '(\w+)'/gm)].map((m) => m[1])
  assert.ok(inCode.length > 0)
  assert.deepEqual(inDoc, inCode)
  const constant = (path: string, name: string): number => {
    const found = new RegExp(`\\b${name}(?: =|:) ([\\d_]+)`).exec(read(path))
    assert.ok(found, `no ${name} in ${path}`)
    return Number(found[1]!.replaceAll('_', ''))
  }
  const limits = 'apps/web/libs/mcp/limits.ts'
  for (const claim of [
    `up to ${constant('packages/core/madison/app-keys/contract.ts', 'APP_KEYS_MAX')} keys`,
    `${constant(limits, 'questionsPerHour')} questions an hour`,
    `${constant(limits, 'callsPerMinute')} requests a minute`,
    `${constant(limits, 'atTheSameTime')} at the same time`,
    `up to ${constant('apps/web/libs/mcp/ask.ts', 'WAIT_MS') / 1000} seconds`,
  ])
    assert.ok(doc.includes(claim), claim)
})

test('connect-an-app.md: a chat of a program starts no other chat and writes no routine', () => {
  assert.match(read(APP_DOC), /It starts no other chat, and makes or edits no routine\./)
  const store = { hasMessageFromApp: () => true } as unknown as Store
  for (const tool of ['launch_chat', 'create_routine', 'edit_routine']) assert.ok(appChatRefusal(store, 's', tool), tool)
})
