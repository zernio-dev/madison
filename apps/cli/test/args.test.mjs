import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NO_SECRET_ARGS, parseArgs } from '../src/args.mjs'

test('no words: install, in the browser, with the browser opened', () => {
  assert.deepEqual(parseArgs([]), {
    verb: 'install',
    dir: null,
    company: null,
    open: true,
    yes: false,
    web: true,
    terminal: false,
    fresh: false,
    from: null,
    zernioKeyFile: null,
    claudeApiKeyFile: null,
    claudeTokenFile: null,
    provider: null,
    openaiApiKeyFile: null,
    brainZip: null,
    brainWebsite: null,
    brand: null,
    starterRules: null,
    help: false,
    version: false,
  })
})

test('a verb and its flags, in any order, with a space or an equals sign', () => {
  const a = parseArgs([
    '--dir',
    '/tmp/m',
    'update',
    '--no-open',
    '--company',
    'Acme Co',
    '--yes',
    '--zernio-key-file=/k',
    '--claude-token-file',
    '/t',
    '--claude-api-key-file=/a',
  ])
  assert.equal(a.verb, 'update')
  assert.equal(a.dir, '/tmp/m')
  assert.equal(a.company, 'Acme Co')
  assert.equal(parseArgs(['--terminal', '--name', 'Old Name']).company, 'Old Name')
  assert.equal(a.open, false)
  assert.equal(a.yes, true)
  assert.equal(a.zernioKeyFile, '/k')
  assert.equal(a.claudeTokenFile, '/t')
  assert.equal(a.claudeApiKeyFile, '/a')
})

test('the browser asks by default (--web says it again): not with --yes, a name or a key file; --terminal and --yes ask elsewhere', () => {
  assert.equal(parseArgs(['--web']).web, true)
  assert.equal(parseArgs(['--terminal']).web, false)
  assert.equal(parseArgs(['--yes']).web, false)
  assert.match(parseArgs(['--web', '--yes']).error, /use one of them/)
  for (const flags of [
    ['--terminal', '--web'],
    ['--terminal', '--yes'],
  ])
    assert.match(parseArgs(flags).error, /--terminal asks in the terminal/)
  for (const more of [
    ['--company', 'Acme'],
    ['--zernio-key-file', '/k'],
    ['--claude-api-key-file', '/a'],
    ['--claude-token-file', '/t'],
  ]) {
    assert.match(parseArgs(['--web', ...more]).error, /leave out --company and the key files/)
    assert.match(parseArgs(more).error, /leave out --company and the key files, or add --yes/)
  }
  assert.equal(parseArgs(['--terminal', '--company', 'Acme']).company, 'Acme')
  assert.equal(parseArgs(['--yes', '--company', 'Acme', '--zernio-key-file', '/k']).zernioKeyFile, '/k')
})

test('--fresh is for an install by a person: not with --yes, and not with another verb', () => {
  assert.equal(parseArgs(['--fresh']).fresh, true)
  assert.equal(parseArgs(['--fresh', '--terminal']).fresh, true)
  assert.match(parseArgs(['--fresh', '--yes']).error, /does not go with --yes/)
  assert.match(parseArgs(['update', '--fresh']).error, /goes with the install only/)
})

test('an unknown word, a second verb, and a flag with no value are errors', () => {
  assert.match(parseArgs(['fly']).error, /do not know "fly"/)
  assert.match(parseArgs(['stop', 'start']).error, /do not know "start"/)
  assert.match(parseArgs(['--dir']).error, /needs a value/)
  assert.match(parseArgs(['--dir', '--no-open']).error, /needs a value/)
  assert.match(parseArgs(['--dir', '']).error, /needs a value/)
})

test('a secret in the command line is refused with one line that says what to do', () => {
  const token = ['sk', 'ant', 'oat01-abcdefghijklmnop'].join('-')
  for (const argv of [
    ['--zernio-key', 'abc'],
    ['--zernio-key=abc'],
    ['--claude-token', 'abc'],
    ['--claude-api-key', 'abc'],
    ['--anthropic-api-key=abc'],
    ['--claude-api-key-file', ['sk', 'ant', 'api03-abcdefghijklmnop'].join('-')],
    ['--token=abc'],
    ['--api-key', 'x'],
    [token],
    ['--company', token],
    ['--zernio-key-file', token],
    ['--openai-api-key', 'abc'],
    ['--gemini-key=abc'],
    ['--openai-api-key-file', ['sk', 'proj', 'abcdefghijklmnop'].join('-')],
    ['--company', ['AIza', 'made-up'].join('')],
    ['--company', ['AQ', 'made-up'].join('.')],
    [`GEMINI_API_KEY=${['AQ', 'made-up'].join('.')}`],
    [`-k=${['sk', 'made-up'].join('-')}`],
  ]) {
    assert.equal(parseArgs(argv).error, NO_SECRET_ARGS, argv.join(' '))
  }
  assert.ok(!NO_SECRET_ARGS.includes('\n'))
  const site = 'https://acme.com/?lang=sk-SK'
  assert.equal(parseArgs(['--yes', '--brain-website', site]).brainWebsite, site)
  assert.equal(parseArgs(['--yes', `--brain-website=${site}`]).brainWebsite, site)
})

test('help and version', () => {
  assert.equal(parseArgs(['--help']).help, true)
  assert.equal(parseArgs(['-v']).version, true)
})

test('the brain flags: a zip or a website (with its brand), with install --yes only', () => {
  const zip = parseArgs(['--yes', '--brain-zip', 'brain.zip'])
  assert.equal(zip.brainZip, 'brain.zip')
  const site = parseArgs(['install', '--yes', '--brain-website=acme.com', '--brand', 'Acme Co'])
  assert.deepEqual([site.brainWebsite, site.brand], ['acme.com', 'Acme Co'])
  assert.match(parseArgs(['--yes', '--brain-zip', 'b.zip', '--brain-website', 'acme.com']).error, /use one of them/)
  assert.match(parseArgs(['--yes', '--brand', 'Acme']).error, /--brand goes with --brain-website/)
  assert.match(parseArgs(['--brain-zip', 'b.zip']).error, /go with install --yes/)
  assert.match(parseArgs(['--terminal', '--brain-website', 'acme.com']).error, /go with install --yes/)
  assert.match(parseArgs(['update', '--yes', '--brain-zip', 'b.zip']).error, /go with install --yes/)
  assert.match(parseArgs(['--yes', '--brain-website']).error, /needs a value/)
})

test('the starter rules: accept-all or skip, with install --yes only', () => {
  assert.equal(parseArgs(['--yes', '--starter-rules', 'accept-all']).starterRules, 'accept-all')
  assert.equal(parseArgs(['install', '--yes', '--starter-rules=skip']).starterRules, 'skip')
  assert.match(parseArgs(['--yes', '--starter-rules', 'some']).error, /accept-all .* or skip/)
  assert.match(parseArgs(['--starter-rules', 'skip']).error, /goes with install --yes/)
  assert.match(parseArgs(['start', '--yes', '--starter-rules', 'skip']).error, /goes with install --yes/)
})

test('the model provider and its key files: with --yes or --terminal, never a key itself', () => {
  const yes = parseArgs(['--yes', '--provider', 'codex', '--openai-api-key-file', '/k/openai'])
  assert.equal(yes.provider, 'codex')
  assert.equal(yes.openaiApiKeyFile, '/k/openai')
  assert.equal(parseArgs(['--terminal', '--provider', 'claude']).provider, 'claude')
  assert.equal(parseArgs(['--yes', '--provider', 'gemini']).provider, 'gemini')
  for (const name of ['mistral', 'openai', 'Gemini'])
    assert.match(parseArgs(['--yes', '--provider', name]).error, /--provider takes claude, codex \(OpenAI\) or gemini/)
  for (const argv of [
    ['--provider', 'codex'],
    ['--openai-api-key-file', '/k/openai'],
  ])
    assert.match(parseArgs(argv).error, /The browser has the model provider/, argv.join(' '))
})
