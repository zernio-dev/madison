// What Codex and Gemini keep of a chat goes with the chat: the files of its own conversations, and of no other chat.
// The last two tests run the REAL programs: skipped unless MADISON_TEST_CODEX_BIN and MADISON_TEST_GEMINI_BIN name them. The model
// is a fake API on 127.0.0.1. No network, no key.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { SessionManager } from '../src/agent.ts'
import type { Config } from '../src/config.ts'
import { removeChatFiles } from '../src/runtime/chat-files.ts'
import { codexProcess, CodexServer } from '../src/runtime/codex.ts'
import { type CodexRpc, RpcError, startCodexRpc } from '../src/runtime/codex-rpc.ts'
import { GeminiHost, geminiProcess, removeGeminiSession } from '../src/runtime/gemini.ts'
import type { AgentEvent, AgentProcess } from '../src/runtime/types.ts'
import type { Workspaces } from '../src/staging.ts'
import { Store } from '../src/store.ts'

const S = 'a'.repeat(24)
const OTHER = 'b'.repeat(24)
const ID = '01a29eb0-b131-7300-b77e-13c74485c805'
/** The same first 8 letters: the CLI's file names cannot tell the two apart. */
const LIKE = '01a29eb0-b209-77e0-a960-0f2ad5439746'
const folder = (name: string) => mkdtempSync(join(tmpdir(), `madison-chat-files-${name}-`))
const write = (path: string, text = 'text') => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  return path
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const missing = (paths: string[]) => paths.filter((path) => !existsSync(path))

function chats() {
  const store = new Store(':memory:')
  for (const id of [S, OTHER]) store.createSession({ id, userEmail: 'a@example.com', permissionMode: 'default', model: null })
  return store
}

test('conversationsOf: every conversation of the chat, also from before a rewind, the oldest first, and none of another chat', () => {
  const store = chats()
  const init = (id: string, sdkSessionId: string) => store.append(id, 'session.init', { sdkSessionId })
  init(S, 'codex:one')
  init(OTHER, 'codex:other')
  store.recordMessage(S, 'x'.repeat(24), 1, { sdkSessionId: 'codex:one', uuid: 'u1' })
  init(S, 'codex:two')
  store.updateSession(S, { sdkSessionId: 'codex:two' })
  store.keepRewindUndo(S)
  store.updateSession(S, { sdkSessionId: 'codex:three' })
  store.setChainPoint(S, { sdkSessionId: 'gemini:four', uuid: 'u4' })
  const found = store.conversationsOf(S)
  assert.deepEqual(found.slice(0, 2), ['codex:one', 'codex:two'])
  assert.deepEqual(found.slice(2).toSorted(), ['codex:three', 'gemini:four'])
  // One that the chat never read from (it closed meanwhile), and one of a chat that is gone.
  assert.deepEqual([store.addConversation(S, 'codex:five'), store.addConversation(S, 'codex:one')], [true, true])
  assert.deepEqual(store.conversationsOf(S).toSorted(), [...found, 'codex:five'].toSorted())
  assert.deepEqual(store.conversationsOf(OTHER), ['codex:other'])
  store.deleteSession(S)
  assert.deepEqual([store.conversationsOf(S), store.addConversation(S, 'codex:six'), store.conversationsOf(S)], [[], false, []])
  assert.deepEqual(store.conversationsOf(OTHER), ['codex:other'])
})

/** A Codex that keeps a thread while a fork of it is there, as the real one does. `broken` threads cannot be deleted. */
function fakeCodex(threads: Record<string, string | null>, broken: string[] = []) {
  let killed = 0
  const rpc = {
    closed: false,
    kill: () => void killed++,
    request: async (method: string, { threadId }: { threadId: string }) => {
      assert.equal(method, 'thread/delete')
      if (!(threadId in threads)) throw new RpcError(method, -32600, `no rollout found for thread id ${threadId}`)
      if (Object.values(threads).includes(threadId) || broken.includes(threadId))
        throw new RpcError(method, -32600, `cannot delete thread ${threadId}`)
      delete threads[threadId]
      return {}
    },
  } as unknown as CodexRpc
  return { rpc, threads, killed: () => killed }
}

test('Codex: the threads of the chat go, a fork before its parent, and no other; one that is gone already is fine', async () => {
  const dataDir = folder('codex')
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  const codex = fakeCodex({ one: null, two: 'one', three: 'one', other: null })
  const base = { dataDir, gemini: null, log: () => {} }
  // The order says nothing of which is a fork of which: it asks again while one more is gone.
  await removeChatFiles(['codex:two', 'codex:gone', 'codex:three', 'codex:one'], {
    ...base,
    codex: { runningRpcs: async () => [codex.rpc] },
    startCodex: async () => assert.fail('an app-server runs already'),
  })
  assert.deepEqual(codex.threads, { other: null })
  assert.equal(codex.killed(), 0, 'the app-server of the chats goes on')

  // Madison is on another runtime now: it starts Codex for the delete, and ends it.
  const starts: Parameters<typeof startCodexRpc>[0][] = []
  const startCodex: typeof startCodexRpc = async (options) => {
    starts.push(options)
    return codex.rpc
  }
  await removeChatFiles(['codex:other'], { ...base, codex: null, startCodex })
  assert.deepEqual([codex.threads, starts.length, codex.killed()], [{}, 1, 1])
  assert.equal(starts[0]!.cwd, join(dataDir, 'codex'))
  assert.deepEqual(Object.keys(starts[0]!.env).toSorted(), ['CODEX_HOME', 'GIT_DIR', 'HOME', 'LANG', 'PATH'], 'no key and no token')
})

test('Codex: a thread that an older app-server still holds is deleted by that one', async () => {
  const dataDir = folder('codex-older')
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  const threads = { held: null, fork: 'held', free: null }
  const [newer, older] = [fakeCodex(threads, ['held', 'fork']), fakeCodex(threads, ['free'])]
  const codex = { runningRpcs: async () => [newer.rpc, older.rpc] }
  await removeChatFiles(['codex:held', 'codex:free', 'codex:fork'], { dataDir, codex, gemini: null, log: () => {} })
  assert.deepEqual(threads, {})
})

test('Codex: what its shell keeps of the thread goes too, also a file that comes a moment later, and nothing of another thread', async () => {
  const dataDir = folder('codex-shell')
  const shells = join(dataDir, 'codex', 'shell_snapshots')
  const shell = (id: string, at: number) => write(join(shells, `${id}.tmp-176650000000000000${at}`))
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  shell(ID, 1)
  const other = shell(LIKE, 2)
  const opts = { dataDir, codex: { runningRpcs: async () => [fakeCodex({ [ID]: null }).rpc] }, gemini: null, log: () => {} }
  setTimeout(() => shell(ID, 3), 100)
  await removeChatFiles([`codex:${ID}`], opts)
  assert.deepEqual(readdirSync(shells), [basename(other)])
  // Codex keeps no thread any more, so nobody asks it.
  renameSync(join(dataDir, 'codex', 'sessions'), join(dataDir, 'away'))
  const alone = { ...opts, codex: null, startCodex: async () => assert.fail('no start') }
  await removeChatFiles([`codex:${LIKE}`], alone)
  assert.deepEqual(readdirSync(shells), [])
  // A link in the place of the folder is said, and what it points to stays.
  const target = join(dataDir, 'elsewhere')
  const kept = write(join(target, `${ID}.tmp-1`))
  renameSync(shells, join(dataDir, 'empty'))
  symlinkSync(target, shells)
  await assert.rejects(removeChatFiles([`codex:${ID}`], alone), /files of this chat that are with Codex/)
  assert.ok(existsSync(kept))
})

test('no Codex is started for a chat with no Codex conversation, or where Codex keeps none', async () => {
  const opts = { dataDir: folder('none'), codex: null, gemini: null, log: () => {}, startCodex: async () => assert.fail('no start') }
  await removeChatFiles(['codex:one'], opts)
  mkdirSync(join(opts.dataDir, 'codex', 'sessions'), { recursive: true })
  await removeChatFiles(['0f0e0d0c-claude', `gemini:${ID}`], opts)
})

test('Codex: a folder that Madison may not read is said, not taken for an empty one', { skip: process.getuid?.() === 0 }, async (t) => {
  const dataDir = folder('codex-closed')
  const home = join(dataDir, 'codex')
  mkdirSync(join(home, 'sessions'), { recursive: true })
  t.after(() => chmodSync(home, 0o700))
  chmodSync(home, 0)
  const logs: string[] = []
  const opts = { dataDir, codex: null, gemini: null, log: (line: string) => logs.push(line) }
  await assert.rejects(removeChatFiles(['codex:one'], opts), /files of this chat that are with Codex/)
  assert.match(logs.join(), /EACCES/)
})

test('Codex says that a thread is gone: Madison looks itself, and a file that stays, a closed folder or a link is said', async (t) => {
  const dataDir = folder('codex-blind')
  const sessions = join(dataDir, 'codex', 'sessions')
  const day = join(sessions, '2026', '12', '22')
  const rollout = (id: string) => join(day, `rollout-2026-12-22T10-00-00-${id}.jsonl`)
  const mine = write(rollout(ID))
  write(rollout(LIKE))
  const codex = fakeCodex({})
  const logs: string[] = []
  const opts = { dataDir, codex: { runningRpcs: async () => [codex.rpc] }, gemini: null, log: (line: string) => logs.push(line) }
  const refused = async (why: RegExp) => {
    logs.length = 0
    await assert.rejects(removeChatFiles([`codex:${ID}`], opts), /files of this chat that are with Codex/)
    assert.match(logs.join(), why)
  }
  await refused(new RegExp(`files stay: rollout-2026-12-22T10-00-00-${ID}`))
  renameSync(mine, join(dataDir, 'away.jsonl'))
  await removeChatFiles([`codex:${ID}`], opts)
  // A folder on the way that is a link, then the first one.
  renameSync(day, join(dataDir, 'day'))
  symlinkSync(join(dataDir, 'day'), day)
  await refused(/22 is a link/)
  renameSync(sessions, join(dataDir, 'moved'))
  symlinkSync(join(dataDir, 'moved'), sessions)
  await refused(/sessions is a link/)
  if (process.getuid?.() === 0) return
  renameSync(join(dataDir, 'moved'), join(dataDir, 'codex', 'archived_sessions'))
  const archived = join(dataDir, 'codex', 'archived_sessions')
  t.after(() => chmodSync(archived, 0o700))
  chmodSync(archived, 0)
  rmSync(sessions)
  await refused(/EACCES/)
})

/** A chat manager whose Codex is `codex` (an app-server that runs), and the lists of what it logged and purged. */
function managerOf(dataDir: string, rpc: CodexRpc) {
  const store = chats()
  const logs: string[] = []
  const purged: string[] = []
  const cfg = { dataDir, agentCwd: '/nonexistent', worktreesDir: '/nonexistent', mcp: { servers: {} } } as unknown as Config
  const workspaces = { purge: async (id: string) => void purged.push(id) } as unknown as Workspaces
  const manager = new SessionManager(store, cfg, (line) => logs.push(line), workspaces)
  manager.useCodex({ server: { runningRpcs: async () => [rpc] } as unknown as CodexServer, imageDir: join(dataDir, 'images') })
  return { manager, store, logs, purged, workspaces }
}

test('a conversation that comes while the chat is deleted goes too, also when the chat is gone by then', async () => {
  const dataDir = folder('late')
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  const codex = fakeCodex({ one: null, late: null, later: null, other: null })
  const { manager, store, workspaces } = managerOf(dataDir, codex.rpc)
  store.append(S, 'session.init', { sdkSessionId: 'codex:one' })
  workspaces.purge = async () => void store.addConversation(S, 'codex:late')
  await manager.purgeSession(S)
  assert.deepEqual([store.getSession(S), Object.keys(codex.threads)], [null, ['later', 'other']])
  // As agent.ts does when Codex has made the thread only now.
  ;(manager as unknown as { keepConversation(id: string, conversation: string): void }).keepConversation(S, 'codex:later')
  for (let i = 0; i < 50 && 'later' in codex.threads; i++) await pause(2)
  assert.deepEqual(Object.keys(codex.threads), ['other'])
})

test('a fork that comes while its parent is refused goes with it, in one delete', async () => {
  const dataDir = folder('fork')
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  const codex = fakeCodex({ one: null, fork: 'one' })
  const { manager, store } = managerOf(dataDir, codex.rpc)
  store.append(S, 'session.init', { sdkSessionId: 'codex:one' })
  const request = codex.rpc.request.bind(codex.rpc)
  codex.rpc.request = (async (...args: Parameters<CodexRpc['request']>) => {
    store.addConversation(S, 'codex:fork')
    return request(...args)
  }) as CodexRpc['request']
  await manager.purgeSession(S)
  assert.deepEqual([store.getSession(S), codex.threads], [null, {}])
})

test('a Codex that is not there any more is named, with what to do', async () => {
  const dataDir = folder('gone')
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  const startCodex: typeof startCodexRpc = (options) => startCodexRpc({ ...options, bin: join(dataDir, 'no-codex') })
  await assert.rejects(removeChatFiles(['codex:one'], { dataDir, codex: null, gemini: null, log: () => {}, startCodex }), {
    code: 'busy',
    message:
      'Madison does not find Codex on this server, and it can still have files of this chat. The chat stays in Deleted. The person who runs Madison installs Codex again; then delete the chat again.',
  })
})

test('a delete that fails is said, the chat stays, and the next try ends it; the other runtime is done meanwhile', async () => {
  const dataDir = folder('failed')
  const session = write(
    join(dataDir, 'gemini', '.gemini', 'tmp', 'work', 'chats', `session-1-${ID.slice(0, 8)}.jsonl`),
    `{"sessionId":"${ID}"}\n`,
  )
  mkdirSync(join(dataDir, 'codex', 'sessions'), { recursive: true })
  const broken = ['one']
  const codex = fakeCodex({ one: null, two: null }, broken)
  const { manager, store, logs, purged } = managerOf(dataDir, codex.rpc)
  for (const id of ['codex:one', 'codex:two', `gemini:${ID}`]) store.append(S, 'session.init', { sdkSessionId: id })
  await assert.rejects(manager.purgeSession(S), {
    status: 503,
    code: 'busy',
    message:
      'Madison could not remove the files of this chat that are with Codex. The chat stays in Deleted. Try again in a minute. If it fails again, the person who runs Madison finds the reason in the log of the agent service.',
  })
  assert.ok(store.getSession(S))
  assert.deepEqual([purged, existsSync(session), Object.keys(codex.threads)], [[], false, ['one']])
  assert.ok(logs.some((line) => line.includes(`session ${S}: Codex files not removed: `)))
  broken.length = 0
  await manager.purgeSession(S)
  assert.deepEqual([store.getSession(S), purged, codex.threads], [null, [S], {}])
  assert.ok(store.getSession(OTHER))
})

test('Gemini: everything under the very id of the session goes, and nothing of a session with a like name', () => {
  const home = folder('gemini')
  const work = join(home, '.gemini', 'tmp', 'work')
  const of = (id: string, n: number) => [
    write(join(work, 'chats', `session-2026-12-20T10-0${n}-${id.slice(0, 8)}.jsonl`), `{"sessionId":"${id}"}\n{}\n`),
    write(join(work, 'tool-outputs', `session-${id}`, 'mcp_zernio_1.txt')),
    write(join(work, 'logs', `session-${id}.jsonl`)),
    write(join(work, id, 'plans', 'plan.md')),
  ]
  const mine = of(ID, 1)
  const rest = [
    ...of(LIKE, 2),
    write(join(work, 'tool-outputs', 'mcp_1.txt')),
    write(join(work, 'chats', 'notes.txt')),
    write(join(work, '.project_root')),
  ]
  removeGeminiSession(home, ID)
  assert.deepEqual(missing(mine), mine)
  assert.equal(existsSync(join(work, 'tool-outputs', `session-${ID}`)), false)
  assert.deepEqual(missing(rest), [])
  // An id that is not one of the CLI's never becomes a path.
  for (const id of ['', '.', '..', '../work', 'chats', 'tool-outputs']) removeGeminiSession(home, id)
  assert.deepEqual(missing(rest), [])
  removeGeminiSession(folder('empty'), ID)
})

test('Gemini: never through a link, of a file or of a folder on the way, and the delete says so', () => {
  const outside = folder('outside')
  const chat = write(join(outside, 'chats', `session-1-${ID.slice(0, 8)}.jsonl`), `{"sessionId":"${ID}"}\n`)
  const kept = [chat, write(join(outside, 'tool-outputs', `session-${ID}`, 'a.txt')), write(join(outside, ID, 'plan.md'))]
  const home = folder('links')
  const work = join(home, '.gemini', 'tmp', 'work')
  mkdirSync(join(work, 'chats'), { recursive: true })
  // The folder of a project, one file, the folder of the tool answers, and a folder with the name of the session.
  symlinkSync(outside, join(home, '.gemini', 'tmp', 'linked'))
  symlinkSync(chat, join(work, 'chats', `session-2-${ID.slice(0, 8)}.jsonl`))
  symlinkSync(join(outside, 'tool-outputs'), join(work, 'tool-outputs'))
  symlinkSync(join(outside, ID), join(work, ID))
  const mine = write(join(work, 'chats', `session-3-${ID.slice(0, 8)}.jsonl`), `{"sessionId":"${ID}"}\n`)
  assert.throws(
    () => removeGeminiSession(home, ID),
    (err: Error) =>
      ['tmp/linked (a link)', 'chats/session-2-', 'work/tool-outputs', `work/${ID}`].every((part) => err.message.includes(part)),
  )
  assert.deepEqual([missing(kept), existsSync(mine)], [[], false])

  const linkedHome = folder('linked-home')
  symlinkSync(join(home, '.gemini'), join(linkedHome, '.gemini'))
  write(mine, `{"sessionId":"${ID}"}\n`)
  assert.throws(() => removeGeminiSession(linkedHome, ID), /\.gemini \(a link\)/)
  assert.ok(existsSync(mine))
})

test('Gemini: a folder that cannot be read is said', { skip: process.getuid?.() === 0 }, (t) => {
  const home = folder('closed')
  const inside = join(home, '.gemini', 'tmp', 'work', 'chats')
  write(join(inside, `session-1-${ID.slice(0, 8)}.jsonl`), `{"sessionId":"${ID}"}\n`)
  t.after(() => chmodSync(inside, 0o700))
  chmodSync(inside, 0)
  const mine = write(join(home, '.gemini', 'tmp', 'other', 'logs', `session-${ID}.jsonl`))
  assert.throws(() => removeGeminiSession(home, ID), /EACCES/)
  assert.equal(existsSync(mine), false, 'the rest of the folders is done')
})

// ---- the real programs

async function listen(t: TestContext, answer: (body: string, req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const api = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => answer(raw, req, res))
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    api.closeAllConnections()
    api.close()
  })
  return `http://127.0.0.1:${(api.address() as AddressInfo).port}`
}

/** Sends one message and waits for its answer: the conversation, and where a rewind to after this answer starts. */
async function turn(proc: AgentProcess, text: string): Promise<{ id: string; uuid: string; ok: boolean }> {
  proc.send({ text, images: [] })
  const out = { id: '', uuid: '', ok: false }
  for await (const events of proc as AsyncIterable<AgentEvent[]>) {
    for (const event of events) {
      if (event.type === 'init') out.id = event.conversationId
      if ('chainPoint' in event && event.chainPoint?.uuid) out.uuid = event.chainPoint.uuid
      if (event.type === 'result') return { ...out, ok: event.result.ok }
    }
  }
  return out
}
/** The files under `dir` that name `text`, but for the databases, whose free pages keep old bytes. */
const naming = (dir: string, text: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.includes('.sqlite'))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => {
      try {
        return path.includes(text) || readFileSync(path, 'utf8').includes(text)
      } catch (err) {
        // A file of the program for a moment only.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw err
      }
    })

const CODEX = process.env.MADISON_TEST_CODEX_BIN
test('the real Codex: a chat with a rewind and an open turn goes whole, another chat stays and goes on', { skip: !CODEX }, async (t) => {
  const url = await listen(t, (body, _req, res) => {
    // This turn never ends: the chat is deleted while Codex works.
    if (body.includes('WAITS')) return
    const id = `resp_${Math.random()}`
    const item = { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text: 'Fine.' }] }
    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'response.created', response: { id } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, output: [], usage } },
    ])
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    res.end()
  })
  const dataDir = folder('real-codex')
  const home = join(dataDir, 'codex')
  const cwd = folder('real-codex-cwd')
  const makeServer = () =>
    new CodexServer({
      bin: CODEX!,
      home,
      model: 'gpt-5.5',
      login: { kind: 'apiKey', baseUrl: `${url}/v1` },
      apiKey: () => 'sk-test',
      proxy: {
        processServers: () => ({ key: 'k'.repeat(64), servers: {}, release: () => {} }),
        bindThread: () => {},
        unbindThread: () => {},
      },
      servers: () => ({}),
      log: () => {},
      version: 'test',
    })
  const server = makeServer()
  t.after(() => server.stop())
  const start = async (text: string, resume: { conversationId: string; lastTurnId: string | null } | null = null) => {
    const proc = codexProcess(server, {
      scope: { kind: 'chat', sessionId: S },
      cwd,
      model: 'gpt-5.5',
      baseInstructions: 'You are Madison.',
      resume,
      ask: async () => null,
      imageDir: join(dataDir, 'images'),
      log: () => {},
    })
    return { proc, ...(await turn(proc, text)) }
  }
  const first = await start('FIRST')
  const rewound = await start('SECOND', { conversationId: first.id, lastTurnId: first.uuid })
  const other = await start('ANOTHER')
  const threads = [first, rewound, other].map(({ id }) => id.replace('codex:', ''))
  assert.equal(new Set(threads).size, 3)
  for (const thread of threads) assert.ok(naming(home, thread).length > 0)
  rewound.proc.send({ text: 'WAITS', images: [] })
  await pause(500)
  for (const { proc } of [first, rewound]) proc.close()

  const opts = { dataDir, codex: server, gemini: null, log: () => {} }
  // As a shell that ends before its snapshot is finished leaves it.
  write(join(home, 'shell_snapshots', `${threads[1]}.tmp-1766500000000000001`))
  await removeChatFiles([first.id, rewound.id], opts)
  await pause(500)
  for (const text of [threads[0]!, threads[1]!, 'FIRST', 'SECOND', 'WAITS']) assert.deepEqual(naming(home, text), [], text)
  await removeChatFiles([first.id, rewound.id], opts)

  // After a new login, for example, a newer app-server runs beside the one that still holds this chat.
  const held = await start('HELD')
  held.proc.close()
  const newer = makeServer()
  t.after(() => newer.stop())
  const { rpc } = await newer.connection()
  await removeChatFiles([held.id], { ...opts, codex: { runningRpcs: async () => [rpc, ...(await server.runningRpcs())] } })
  assert.deepEqual(naming(home, 'HELD'), [])
  await newer.stop()
  await rpc.exited

  other.proc.close()
  const again = await start('AFTER', { conversationId: other.id, lastTurnId: null })
  assert.deepEqual([again.id, again.ok], [other.id, true])
  again.proc.close()

  // Codex is not the runtime any more: Madison starts it for the delete, with no key. Codex follows no link, and Madison says that.
  const [last] = await server.runningRpcs()
  await server.stop()
  await last!.exited
  const file = naming(home, 'ANOTHER')[0]!
  const target = join(dataDir, 'target.jsonl')
  renameSync(file, target)
  symlinkSync(target, file)
  const startCodex: typeof startCodexRpc = (options) => startCodexRpc({ ...options, bin: CODEX! })
  const alone = { ...opts, codex: null, startCodex }
  await assert.rejects(removeChatFiles([other.id], alone), /files of this chat that are with Codex/)
  assert.ok(existsSync(target))
  // `file` is the link itself: the file takes its place again.
  renameSync(target, file)
  // The folder of all threads: a link, then one that nobody can open. Codex alone could say that the thread is gone.
  const sessions = join(home, 'sessions')
  const moved = join(dataDir, 'moved')
  renameSync(sessions, moved)
  symlinkSync(moved, sessions)
  await assert.rejects(removeChatFiles([other.id], alone), /files of this chat that are with Codex/)
  rmSync(sessions)
  renameSync(moved, sessions)
  if (process.getuid?.() !== 0) {
    chmodSync(sessions, 0)
    await assert
      .rejects(removeChatFiles([other.id], alone), /files of this chat that are with Codex/)
      .finally(() => chmodSync(sessions, 0o700))
  }
  assert.ok(existsSync(file))
  await removeChatFiles([other.id], alone)
  assert.deepEqual(naming(home, threads[2]!), [])
})

const GEMINI = process.env.MADISON_TEST_GEMINI_BIN
test('the real Gemini CLI: the files of a deleted chat go while it runs, another chat stays and goes on', { skip: !GEMINI }, async (t) => {
  const url = await listen(t, (_body, req, res) => {
    if (!req.url?.includes(':streamGenerateContent')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"totalTokens":1}')
      return
    }
    const answer = {
      candidates: [{ content: { role: 'model', parts: [{ text: 'Fine.' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 },
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify(answer)}\r\n\r\n`)
  })
  const dataDir = folder('real-gemini')
  const root = join(dataDir, 'gemini')
  const host = new GeminiHost({
    command: process.execPath,
    args: [GEMINI!],
    root,
    model: 'gemini-fake',
    servers: [],
    instructions: 'You are Madison.',
    apiKey: () => 'fake-gemini-key',
    baseUrl: url,
    log: () => {},
  })
  t.after(() => host.close())
  const start = async (text: string, resumeId: string | null = null) => {
    const proc = geminiProcess(host, { mcp: { servers: [], bind: () => {}, unbind: () => {}, release: () => {} }, resumeId })
    const out = await turn(proc, text)
    proc.close()
    return out
  }
  const first = await start('FIRST')
  const other = await start('ANOTHER')
  const files = (text: string) => naming(join(root, '.gemini'), text.replace('gemini:', ''))
  assert.ok(files(first.id).length > 0 && files(other.id).length > 0)
  await removeChatFiles([first.id], { dataDir, codex: null, gemini: host, log: () => {} })
  assert.deepEqual([files(first.id), files('FIRST')], [[], []])
  const again = await start('AFTER', other.id)
  assert.deepEqual([again.id, again.ok], [other.id, true])

  // No CLI runs any more.
  host.close()
  await pause(1000)
  await removeChatFiles([other.id], { dataDir, codex: null, gemini: null, log: () => {} })
  assert.deepEqual([files(other.id), files('ANOTHER')], [[], []])
})
