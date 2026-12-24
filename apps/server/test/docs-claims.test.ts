// Claims of the docs that the code can check: a path that must exist, a limit that must be the constant's, a button that must
// be on a page, a route that must do what the doc says. Each one was wrong once.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../src/config.ts'
import { ALWAYS_LOADED_CAP } from '../src/always-loaded.ts'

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
