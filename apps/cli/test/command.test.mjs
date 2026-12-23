import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { commandOf, quoted } from '../src/command.mjs'

const CLI = fileURLToPath(new URL('..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), "madison it's a folder "))
after(() => rmSync(root, { recursive: true, force: true }))

test('the published package names npx, and a copy of the repository its own file', () => {
  assert.equal(commandOf('/home/mia/.npm/_npx/1a2b/node_modules/@zernio/madison/bin.mjs'), 'npx @zernio/madison')
  assert.equal(commandOf('/usr/lib/node_modules/@zernio/madison/bin.mjs'), 'npx @zernio/madison')
  assert.equal(commandOf('/home/mia/madison/apps/cli/bin.mjs'), 'node /home/mia/madison/apps/cli/bin.mjs')
})

test('a folder with a space or a quote stays one word in the shell', () => {
  for (const word of ['/home/mia/ads', "/home/mia/it's my folder $HOME"])
    assert.equal(execFileSync('sh', ['-c', `printf %s ${quoted(word)}`], { encoding: 'utf8' }), word)
})

test('the command that a text names works: installed as a package, and from a folder with a space and a quote in its name', () => {
  for (const [folder, command] of [
    ['node_modules/@zernio/madison', 'npx @zernio/madison'],
    ['clone/apps/cli', null],
  ]) {
    const at = join(root, folder)
    cpSync(join(CLI, 'src'), join(at, 'src'), { recursive: true })
    for (const file of ['bin.mjs', 'package.json']) cpSync(join(CLI, file), join(at, file))
    const { stdout, stderr } = spawnSync(process.execPath, [join(at, 'bin.mjs'), 'fly'], { encoding: 'utf8' })
    const named = /Run (.+) --help\./.exec(stdout + stderr)?.[1]
    if (command) assert.equal(named, command)
    else assert.match(execFileSync('bash', ['-c', `${named} --help`], { encoding: 'utf8' }), /install and run it on your computer/)
  }
})

test('no text names a `madison` command, which npx does not install', () => {
  for (const file of readdirSync(join(CLI, 'src')))
    assert.doesNotMatch(
      readFileSync(join(CLI, 'src', file), 'utf8'),
      /(?<!@zernio\/)\bmadison (?:--|start|stop|status|update|uninstall|install)\b/,
      file,
    )
})
