import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createApp, type Deps } from '../src/app.ts'
import { MAX_ASSET_BYTES } from '../src/asset-file.ts'
import { Overlay } from '../src/overlay.ts'

const TOKEN = 't'.repeat(32)
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'

const base = mkdtempSync(join(tmpdir(), 'asset-'))
after(() => rmSync(base, { recursive: true, force: true }))
const root = join(base, 'checkout')
const put = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(base, path)), { recursive: true })
  writeFileSync(join(base, path), content)
}
put('checkout/CLAUDE.md', 'master')
put('checkout/assets/INDEX.md', '# Assets')
put('checkout/assets/brand/logo.svg', SVG)
put('checkout/assets/brand/Logo 2.PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
put('checkout/assets/brand/page.html', '<p>')
put('checkout/assets/brand/.hidden.png', 'x')
put('checkout/assets-private/secret.png', 'secret')
put('outside/secret.png', 'secret')
mkdirSync(join(root, 'assets/folder.png'))
symlinkSync(join(base, 'outside/secret.png'), join(root, 'assets/brand/link.png'))
symlinkSync(join(root, 'assets/brand/logo.svg'), join(root, 'assets/brand/link-inside.svg'))
symlinkSync(join(base, 'outside'), join(root, 'assets/linked'))
for (const [name, size] of [
  ['big.png', MAX_ASSET_BYTES + 1],
  ['fits.png', MAX_ASSET_BYTES],
] as const) {
  put(`checkout/assets/${name}`, '')
  truncateSync(join(root, 'assets', name), size)
}

const appAt = (agentCwd: string) =>
  createApp({ cfg: { token: TOKEN, agentCwd }, store: {}, manager: {}, version: 't', log: () => {} } as unknown as Deps)
const app = appAt(root)
const auth = { authorization: `Bearer ${TOKEN}` }
const get = (path: string, from = app) => from.request(`/brain/asset?path=${encodeURIComponent(path)}`, { headers: auth })

test('an asset comes back as its bytes, and an SVG can run nothing', async () => {
  const svg = await get('assets/brand/logo.svg')
  assert.equal(svg.status, 200)
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml')
  assert.equal(svg.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(svg.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox")
  assert.equal(await svg.text(), SVG)

  const png = await get('assets/brand/Logo 2.PNG')
  assert.equal(png.headers.get('content-type'), 'image/png')
  assert.deepEqual([...new Uint8Array(await png.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47])
})

test('a checkout that is itself behind a symlink still serves its assets', async () => {
  symlinkSync(root, join(base, 'current'))
  assert.equal((await get('assets/brand/logo.svg', appAt(join(base, 'current')))).status, 200)
})

test('the text of a file of the map, and of no other file', async () => {
  put('brain/CLAUDE.md', '# Madison')
  put('brain/knowledge/icp.md', '# Who buys')
  put('brain/knowledge/raw.md', Buffer.from([0x61, 0xff, 0x62]))
  put('brain/knowledge/big.md', 'a'.repeat(1024 * 1024 + 1))
  put('brain/knowledge/notes.txt', 'not on the map')
  put('brain/.claude/skills/ad-copy/SKILL.md', '---\ntitle: Ad copy\ndescription: Writes ads.\n---\nWrite.')
  put('brain/.claude/settings.json', '{}')
  put('outside/secret.md', 'secret')
  symlinkSync(join(base, 'outside/secret.md'), join(base, 'brain/knowledge/link.md'))
  const brain = join(base, 'brain')
  const text = (path: string) => appAt(brain).request(`/brain/text?path=${encodeURIComponent(path)}`, { headers: auth })
  assert.deepEqual(await (await text('knowledge/icp.md')).json(), {
    kind: 'text',
    path: 'knowledge/icp.md',
    size: 10,
    markdown: true,
    content: '# Who buys',
  })
  assert.equal(((await (await text('.claude/skills/ad-copy/SKILL.md')).json()) as { kind: string }).kind, 'text')
  assert.equal(((await (await text('knowledge/raw.md')).json()) as { kind: string }).kind, 'binary')
  assert.deepEqual(await (await text('knowledge/big.md')).json(), { kind: 'too_big', path: 'knowledge/big.md', size: 1024 * 1024 + 1 })
  for (const path of [
    '',
    'knowledge',
    'knowledge/notes.txt',
    'knowledge/link.md',
    'knowledge/../../outside/secret.md',
    '../outside/secret.md',
    join(base, 'outside/secret.md'),
    join(brain, 'CLAUDE.md'),
    './CLAUDE.md',
    '.claude/settings.json',
    'job/daily-review',
  ])
    assert.equal((await text(path)).status, 404, path)
  assert.equal((await appAt(brain).request('/brain/text?path=CLAUDE.md')).status, 401)
})

test('text says it is UTF-8, so a browser that opens it does not guess', async () => {
  assert.equal((await get('assets/INDEX.md')).headers.get('content-type'), 'text/markdown; charset=utf-8')
})

test('with a company folder: its assets over the defaults, and not its symlinks', async () => {
  put('code/defaults/assets/INDEX.md', 'default index')
  put('code/defaults/assets/default.txt', 'default')
  put('company/assets/INDEX.md', 'company index')
  symlinkSync(join(base, 'outside/secret.png'), join(base, 'company/assets/link.png'))
  for (const args of [
    ['init', '-q'],
    ['add', '-A'],
  ])
    execFileSync('git', ['-C', join(base, 'company'), ...args])
  const overlay = new Overlay({
    companyDir: join(base, 'company'),
    split: true,
    defaultsDir: join(base, 'code/defaults'),
    codeDir: join(base, 'code'),
    liveDir: join(base, 'live'),
  })
  overlay.refresh()
  const merged = appAt(overlay.liveDir)
  assert.equal(await (await get('assets/INDEX.md', merged)).text(), 'company index')
  assert.equal(await (await get('assets/default.txt', merged)).text(), 'default')
  assert.equal((await get('assets/link.png', merged)).status, 404)
})

test('a path out of the assets folder is refused, however it is written', async () => {
  const paths = [
    '',
    'assets',
    'assets/',
    'CLAUDE.md',
    '../outside/secret.png',
    'assets/../../outside/secret.png',
    'assets/../assets-private/secret.png',
    'assets-private/secret.png',
    join(base, 'outside/secret.png'),
    '/assets/brand/logo.svg',
    'assets//brand/logo.svg',
    'assets/./brand/logo.svg',
    'assets\\..\\CLAUDE.md',
    'assets/%2e%2e/%2e%2e/outside/secret.png',
    'assets/brand/logo.svg\0.png',
    'assets/brand/.hidden.png',
  ]
  for (const path of paths) {
    const res = await get(path)
    assert.ok(res.status === 400 || res.status === 404, `${JSON.stringify(path)} answered ${res.status}`)
    assert.doesNotMatch(await res.text(), /^secret|master/)
  }
  // Encoded by hand, so that the server decodes it once.
  assert.equal((await app.request('/brain/asset?path=assets%2F..%2F..%2Foutside%2Fsecret.png', { headers: auth })).status, 400)
  assert.equal((await app.request('/brain/asset', { headers: auth })).status, 400)
})

test('a symlink is refused: the file, one that stays inside, a folder on the way, and the assets folder itself', async () => {
  for (const path of ['assets/brand/link.png', 'assets/brand/link-inside.svg', 'assets/linked/secret.png'])
    assert.equal((await get(path)).status, 404, path)
  mkdirSync(join(base, 'other'))
  symlinkSync(join(base, 'outside'), join(base, 'other/assets'))
  assert.equal((await get('assets/secret.png', appAt(join(base, 'other')))).status, 404)
})

test('a type off the list, a file over the limit, a folder and a missing file are refused', async () => {
  assert.equal((await get('assets/brand/page.html')).status, 400)
  const big = await get('assets/big.png')
  assert.equal(big.status, 400)
  assert.match(await big.text(), /over 10 MB/)
  assert.equal((await get('assets/fits.png')).status, 200)
  assert.equal((await get('assets/folder.png')).status, 404)
  assert.equal((await get('assets/none.png')).status, 404)
})

test('without the bearer nothing is read', async () => {
  assert.equal((await app.request('/brain/asset?path=assets/brand/logo.svg')).status, 401)
})
