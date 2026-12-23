import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { SessionManager } from '../src/agent.ts'
import { createApp, type Deps } from '../src/app.ts'
import { ChatImages } from '../src/chat-images.ts'
import type { Config } from '../src/config.ts'
import { MAX_IMAGE_BYTES } from '../src/images.ts'
import { Store } from '../src/store.ts'
import type { Workspaces } from '../src/staging.ts'

const TOKEN = 't'.repeat(32)
const S = 'a'.repeat(24)
const OTHER = 'b'.repeat(24)
const M1 = '1'.repeat(24)
const M2 = '2'.repeat(24)
const cfg = { token: TOKEN, agentCwd: '/nonexistent', worktreesDir: '/nonexistent', mcp: { servers: {} } } as unknown as Config

/** A real PNG header followed by filler: what the type check reads is the first bytes. */
const png = (extra = 8) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(extra, 7)])
const jpeg = () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

/** A folder of the test (never a real one), listed by names that are in it. */
const made: string[] = []
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})
function folder() {
  const root = mkdtempSync(join(tmpdir(), 'chat-images-test-'))
  made.push(root)
  return { root, dir: join(root, 'chat-images') }
}

/** All the files and folders under `dir`, relative, so a test can say that nothing of a chat is left. */
function tree(dir: string, at = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? [`${at}${e.name}/`, ...tree(join(dir, e.name), `${at}${e.name}/`)] : [`${at}${e.name}`],
  )
}

function fixture(env: Record<string, string | undefined> = { MADISON_AUTH: 'local' }) {
  const dirs = folder()
  const store = new Store(':memory:')
  for (const id of [S, OTHER]) store.createSession({ id, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  const purged: string[] = []
  const workspaces = { purge: async (id: string) => void purged.push(id), remove: async () => {} } as unknown as Workspaces
  const manager = new SessionManager(store, cfg, () => {}, workspaces)
  manager.submit = () => {}
  const images = new ChatImages(dirs.dir)
  if (env.MADISON_AUTH === 'local') manager.images = images
  const app = createApp({ store, manager, cfg, version: 't', log: () => {}, env } as unknown as Deps)
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  const anonymous = (path: string) => app.request(path)
  const send = (id: string, messageId: string, files: Buffer[]) =>
    call('POST', `/sessions/${id}/messages`, {
      messageId,
      text: 'look',
      userEmail: 'a@example.com',
      images: files.map((f) => ({ data: f.toString('base64'), mediaType: 'image/png' })),
    })
  return { ...dirs, store, manager, images, call, anonymous, send, purged }
}

test('a message with images keeps them in a folder of its chat and says so in its event', async () => {
  const f = fixture()
  const res = await f.send(S, M1, [png(), jpeg()])
  assert.equal(res.status, 202, await res.clone().text())
  assert.deepEqual(tree(f.dir).sort(), [`${S}/`, `${S}/${M1}-0.png`, `${S}/${M1}-1.jpg`])
  assert.deepEqual(readFileSync(join(f.dir, S, `${M1}-0.png`)), png())
  assert.equal(statSync(join(f.dir, S)).mode & 0o777, 0o700)
  assert.equal(statSync(join(f.dir, S, `${M1}-0.png`)).mode & 0o777, 0o600)
  const event = f.store.eventsAfter(S, 0).find((e) => e.type === 'user.message')!
  assert.deepEqual((event.payload as any).images, [
    { mediaType: 'image/png', bytes: png().byteLength, stored: true },
    { mediaType: 'image/jpeg', bytes: jpeg().byteLength, stored: true },
  ])
})

test('the route gives the image back with the type of its bytes and locked-down headers', async () => {
  const f = fixture()
  await f.send(S, M1, [png(), jpeg()])
  const first = await f.call('GET', `/sessions/${S}/images/${M1}/0`)
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/png')
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff')
  assert.match(first.headers.get('content-security-policy')!, /sandbox/)
  assert.equal(first.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), png())
  assert.equal((await f.call('GET', `/sessions/${S}/images/${M1}/1`)).headers.get('content-type'), 'image/jpeg')
})

test('the route answers 404 for what is not there, and for every id that is not an id', async () => {
  const f = fixture()
  await f.send(S, M1, [png()])
  const get = async (path: string) => (await f.call('GET', path)).status
  assert.equal(await get(`/sessions/${S}/images/${M1}/1`), 404, 'no second image')
  assert.equal(await get(`/sessions/${S}/images/${M2}/0`), 404, 'another message')
  assert.equal(await get(`/sessions/${OTHER}/images/${M1}/0`), 404, 'another chat does not see it')
  assert.equal(await get(`/sessions/${'c'.repeat(24)}/images/${M1}/0`), 404, 'no such chat')
  for (const bad of ['..', '%2e%2e', '..%2f..%2fetc', `${M1}.png`, 'A'.repeat(24), `${M1}%00`, '*'])
    assert.equal(await get(`/sessions/${S}/images/${bad}/0`), 404, bad)
  for (const index of ['5', '-1', '01', '0.png', 'a', '%2e']) assert.equal(await get(`/sessions/${S}/images/${M1}/${index}`), 404, index)
  assert.equal((await f.anonymous(`/sessions/${S}/images/${M1}/0`)).status, 401)
})

test('only a self-hosted install keeps images: the other has no folder, no flag and no route', async () => {
  const f = fixture({ MADISON_AUTH: 'zernio' })
  const res = await f.send(S, M1, [png()])
  assert.equal(res.status, 202)
  assert.deepEqual(tree(f.dir), [])
  const event = f.store.eventsAfter(S, 0).find((e) => e.type === 'user.message')!
  assert.deepEqual((event.payload as any).images, [{ mediaType: 'image/png', bytes: png().byteLength }])
  assert.equal((await f.call('GET', `/sessions/${S}/images/${M1}/0`)).status, 404)
})

test('the limits stay: 4 MB, five images, PNG/JPEG/GIF/WebP by content, and a refused message leaves no file', async () => {
  const f = fixture()
  const big = png(MAX_IMAGE_BYTES)
  assert.equal((await f.send(S, M1, [big])).status, 400)
  assert.equal((await f.send(S, M1, [png(), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')])).status, 400)
  assert.equal((await f.send(S, M1, Array(6).fill(png()))).status, 400)
  assert.deepEqual(tree(f.dir), [], 'nothing was written, also for the png that came before the bad one')
  assert.equal((await f.send(S, M1, Array(5).fill(png()))).status, 202)
  assert.equal(tree(f.dir).filter((n) => n.endsWith('.png')).length, 5)
})

test('a message that cannot be stored is not accepted and not logged', async () => {
  const f = fixture()
  // A file where the folder of the chat must be.
  mkdirSync(f.dir, { recursive: true })
  writeFileSync(join(f.dir, S), 'in the way')
  const before = f.store.getSession(S)!.lastSeq
  const res = await f.send(S, M1, [png()])
  assert.ok(res.status >= 500)
  assert.equal(f.store.getSession(S)!.lastSeq, before)
})

test('a message that fails after its images were written leaves no file of it', async () => {
  const f = fixture()
  f.store.append = () => {
    throw new Error('database is locked')
  }
  const res = await f.send(S, M1, [png(), jpeg()])
  assert.ok(res.status >= 500)
  assert.deepEqual(
    tree(f.dir).filter((name) => name.includes(M1)),
    [],
  )
})

test('an image of a message that is stored twice is replaced, not refused', () => {
  const f = fixture()
  f.images.save(S, M1, [{ data: png(3) }])
  f.images.save(S, M1, [{ data: png(9) }])
  assert.deepEqual(f.images.read(S, M1, 0).data, png(9))
  assert.deepEqual(tree(f.images.root).sort(), [`${S}/`, `${S}/${M1}-0.png`])
  // A crash left a partial file, and the retry has another type at the same index: one file per index stays.
  writeFileSync(join(f.images.root, S, `${M1}-0.png.partial`), 'half')
  f.images.save(S, M1, [{ data: jpeg() }])
  assert.deepEqual(tree(f.images.root).sort(), [`${S}/`, `${S}/${M1}-0.jpg`])
  assert.equal(f.images.read(S, M1, 0).mediaType, 'image/jpeg')
})

test('a link in the folder is never followed', () => {
  const f = fixture()
  const secret = join(f.root, 'secret.png')
  writeFileSync(secret, png())
  f.images.save(S, M1, [{ data: png() }])
  // The file of an image swapped for a link to a file outside.
  rmSync(join(f.images.root, S, `${M1}-0.png`))
  symlinkSync(secret, join(f.images.root, S, `${M1}-0.png`))
  assert.throws(() => f.images.read(S, M1, 0), /not found/)
  // The folder of the chat swapped for a link to a folder outside.
  rmSync(join(f.images.root, S), { recursive: true })
  mkdirSync(join(f.root, 'outside'))
  writeFileSync(join(f.root, 'outside', `${M1}-0.png`), png())
  symlinkSync(join(f.root, 'outside'), join(f.images.root, S))
  assert.throws(() => f.images.read(S, M1, 0), /not found/)
  // And a delete of that chat removes the link, not what it points to.
  f.images.removeSession(S)
  assert.equal(existsSync(join(f.images.root, S)), false)
  assert.equal(existsSync(join(f.root, 'outside', `${M1}-0.png`)), true)
})

test('a file whose bytes do not match its name is not served', () => {
  const f = fixture()
  f.images.save(S, M1, [{ data: png() }])
  writeFileSync(join(f.images.root, S, `${M1}-0.png`), '<script>alert(1)</script>')
  assert.throws(() => f.images.read(S, M1, 0), /not found/)
})

test('ids that are not ids reach no path', () => {
  const f = fixture()
  for (const bad of ['', '..', '../x', 'a'.repeat(23), 'A'.repeat(24), `${S}/..`, `${S}\0`]) {
    assert.throws(() => f.images.save(bad, M1, [{ data: png() }]), /not valid/, bad)
    assert.throws(() => f.images.removeSession(bad), /not valid/, bad)
    assert.throws(() => f.images.read(bad, M1, 0), /not valid|not found/, bad)
  }
  assert.throws(() => f.images.save(S, '../x', [{ data: png() }]), /not valid/)
  assert.deepEqual(tree(f.root), [])
})

test('deleting a chat for good leaves no image of it, and no image of another chat is touched', async () => {
  const f = fixture()
  await f.send(S, M1, [png(), jpeg()])
  await f.send(OTHER, M2, [png()])
  // Delete: the chat is in Deleted and can come back, so its images stay.
  assert.equal((await f.call('DELETE', `/sessions/${S}`)).status, 200)
  assert.equal(f.images.has(S), true)
  assert.equal((await f.call('POST', `/sessions/${S}/reopen`)).status, 200)
  assert.equal((await f.call('GET', `/sessions/${S}/images/${M1}/0`)).status, 200, 'restored, and its image is there')
  await f.call('DELETE', `/sessions/${S}`)
  // Delete for good: the worktree and the Claude files (here: the fake), the images and the rows go in one call.
  assert.equal((await f.call('DELETE', `/sessions/${S}?purge=true`)).status, 200)
  assert.deepEqual(f.purged, [S])
  assert.equal(f.store.getSession(S), null)
  assert.deepEqual(
    tree(f.images.root).filter((name) => name.startsWith(S)),
    [],
    'no file or folder of the chat is left',
  )
  assert.equal(lstatSync(join(f.images.root, OTHER, `${M2}-0.png`)).isFile(), true, 'the other chat keeps its image')
  assert.equal((await f.call('GET', `/sessions/${S}/images/${M1}/0`)).status, 404)
})

test('a delete for good that fails keeps the chat and its images, so the next run does it again', async () => {
  const f = fixture()
  await f.send(S, M1, [png()])
  f.manager.workspaces.purge = async () => {
    throw new Error('disk busy')
  }
  assert.equal((await f.call('DELETE', `/sessions/${S}?purge=true`)).status, 500)
  assert.ok(f.store.getSession(S))
  assert.equal(f.images.has(S), true)
  f.manager.workspaces.purge = async () => {}
  assert.equal((await f.call('DELETE', `/sessions/${S}?purge=true`)).status, 200)
  assert.deepEqual(tree(f.images.root), [])
})

test('the sweep removes the folders of chats that no longer exist, and counts them', () => {
  const f = fixture()
  const gone = 'c'.repeat(24)
  f.images.save(S, M1, [{ data: png() }])
  f.images.save(gone, M1, [{ data: png() }])
  writeFileSync(join(f.images.root, 'stray.txt'), 'x')
  mkdirSync(join(f.images.root, 'not-an-id'))
  const secret = join(f.root, 'secret.png')
  writeFileSync(secret, png())
  symlinkSync(f.root, join(f.images.root, 'd'.repeat(24)))
  const result = f.images.sweep((id) => f.store.getSession(id) !== null)
  assert.deepEqual(result, { folders: 4, kept: 1 })
  assert.deepEqual(tree(f.images.root).sort(), [`${S}/`, `${S}/${M1}-0.png`])
  assert.equal(existsSync(secret), true, 'a link is removed, not followed')
  assert.deepEqual(
    f.images.sweep((id) => f.store.getSession(id) !== null),
    { folders: 0, kept: 1 },
    'a second run finds nothing',
  )
  assert.deepEqual(
    new ChatImages(join(f.root, 'missing')).sweep(() => true),
    { folders: 0, kept: 0 },
    'no folder, nothing to do',
  )
})
