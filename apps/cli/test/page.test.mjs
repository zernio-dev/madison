// The page of the package on npm (README.md), and what npm packs. npm shows the page alone: a relative link or picture is dead there.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseArgs } from '../src/args.mjs'

const cli = join(import.meta.dirname, '..')
const page = readFileSync(join(cli, 'README.md'), 'utf8')

test('each link and picture of the npm page has its whole address', () => {
  const found = [...page.matchAll(/(?:src|href)="([^"]*)"|\]\(([^)]*)\)/g)].map((m) => m[1] ?? m[2])
  assert.ok(found.length > 10)
  assert.deepEqual(
    found.filter((address) => !address.startsWith('https://')),
    [],
  )
})

test('the launcher knows each command of the npm page', () => {
  const commands = [...page.matchAll(/npx @zernio\/madison(?:@latest)?([^`\n]*)/g)].map((m) => m[1].trim().split(' ').filter(Boolean))
  assert.ok(commands.length > 6)
  for (const words of commands) assert.equal(parseArgs(words).error, undefined, words.join(' '))
})

test('npm packs the program and its page, and not the text for developers', () => {
  const run = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: cli, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const packed = JSON.parse(run.stdout)[0].files.map((file) => file.path)
  const src = readdirSync(join(cli, 'src')).map((name) => `src/${name}`)
  // A pack on this computer leaves the license here (release-files.mjs), and npm takes it by itself.
  assert.deepEqual(packed.filter((path) => path !== 'LICENSE').sort(), ['README.md', 'bin.mjs', 'package.json', ...src].sort())
})
