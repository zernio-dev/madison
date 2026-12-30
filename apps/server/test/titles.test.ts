import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp, type Deps } from '../src/app.ts'
import type { Config } from '../src/config.ts'
import { cleanTitle, TITLE_PROMPT } from '@madison/chat-tools'
import { titleWriter } from '../src/titles.ts'

const TOKEN = 't'.repeat(32)
const cfg = {
  token: TOKEN,
  agentCwd: '/srv/madison',
  zernioApiKey: null,
  claudeExecutable: '/bin/claude',
  titleModel: 'claude-haiku-5-5',
} as unknown as Config

type Call = { prompt: unknown; options: Record<string, unknown> }

/** A stand-in for the SDK's `query`: records the call and yields the given messages. */
function fakeRun(messages: Record<string, unknown>[], calls: Call[] = [], gate?: Promise<void>) {
  return ((args: Call) => {
    calls.push(args)
    return (async function* () {
      await gate
      for (const m of messages) yield m
    })()
  }) as never
}
const success = (result: string) => ({ type: 'result', subtype: 'success', is_error: false, result })

test('cleanTitle keeps the first line, without quotes or the ending period', () => {
  assert.equal(cleanTitle('"Meta CPA jump."\nHope that helps'), 'Meta CPA jump')
  assert.equal(cleanTitle('Why Meta CPA jumped?'), 'Why Meta CPA jumped')
  assert.equal(cleanTitle('Spend by campaign…'), 'Spend by campaign')
  assert.equal(cleanTitle('  '), '')
  assert.equal(cleanTitle('x'.repeat(200)).length, 80)
})

test('a title is one turn of the small model, with no tools, MCP servers, project settings or saved session', async () => {
  const calls: Call[] = []
  const write = titleWriter(cfg, () => {}, fakeRun([{ type: 'system', subtype: 'init' }, success('Meta leads CPA jump')], calls))

  assert.equal(await write('Why did Meta CPA jump last week?'), 'Meta leads CPA jump')

  const { prompt, options } = calls[0]!
  assert.equal(prompt, 'Why did Meta CPA jump last week?')
  assert.equal(options.model, 'claude-haiku-5-5')
  assert.equal(options.systemPrompt, TITLE_PROMPT)
  assert.equal(options.maxTurns, 1)
  assert.deepEqual(options.tools, [])
  assert.deepEqual(options.mcpServers, {})
  assert.deepEqual(options.settingSources, [])
  assert.equal(options.strictMcpConfig, true)
  assert.equal(options.persistSession, false)
  assert.match(String(options.cwd), /madison-titles-/)
  assert.deepEqual(await (options.canUseTool as (...args: unknown[]) => Promise<unknown>)('Bash', {}), {
    behavior: 'deny',
    message: 'This call uses no tools.',
  })
})

test('no @ in the text of a title opens a file; addresses and links stay', async () => {
  const sent = async (text: string) => {
    const calls: Call[] = []
    await titleWriter(cfg, () => {}, fakeRun([success('A title')], calls))(text)
    return calls[0]!.prompt
  }
  for (const [text, safe] of [
    ['Read @/a/b.txt', 'Read @ /a/b.txt'],
    ['Read @@/a/b.txt and @@@~/b', 'Read @ @ /a/b.txt and @ @ @ ~/b'],
    ['Read @"/a b" (@/a) @../b @notes.md', 'Read @ "/a b" (@ /a) @ ../b @ notes.md'],
    ['x@/a/b', 'x@ /a/b'],
  ] as const)
    assert.equal(await sent(text), safe)
  for (const text of ['Mail ana@example.com', 'https://www.youtube.com/@zernio', 'https://www.tiktok.com/@brand/video/7', 'CPA @ 5'])
    assert.equal(await sent(text), text)
})

test('a title for a chat is written on the runtime of that chat, not on the one of new work', async () => {
  const calls: Call[] = []
  const newWork = () => {
    throw new Error('the runtime of new work was asked')
  }
  const write = titleWriter(cfg, () => {}, fakeRun([success('Meta leads CPA')], calls), newWork, newWork)
  assert.equal(await write('Why did Meta CPA jump?', { codex: null, gemini: null }), 'Meta leads CPA')
  assert.equal(calls.length, 1)
  await assert.rejects(write('Why did Meta CPA jump?'), /new work/)
})

test('a failed, empty or missing result is a 502, never a made-up title', async () => {
  const lines: string[] = []
  const failed = titleWriter(
    cfg,
    (line) => lines.push(line),
    fakeRun([{ type: 'result', subtype: 'error_max_turns', is_error: true, errors: [] }]),
  )
  await assert.rejects(failed('hi'), { status: 502 })
  await assert.rejects(titleWriter(cfg, () => {}, fakeRun([success(' "" ')]))('hi'), { status: 502 })
  await assert.rejects(titleWriter(cfg, () => {}, fakeRun([]))('hi'), { status: 502 })
  await assert.rejects(
    titleWriter(cfg, () => {}, (() => {
      throw new Error('spawn ENOENT')
    }) as never)('hi'),
    { status: 502 },
  )
  assert.match(lines.join('\n'), /titles: the title call failed/)
})

test('a third title while two run is refused as busy, and the slots free up after', async () => {
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const write = titleWriter(cfg, () => {}, fakeRun([success('Spend by campaign')], [], gate))

  const first = write('a')
  const second = write('b')
  await assert.rejects(write('c'), { status: 503, code: 'busy' })
  release()
  assert.deepEqual(await Promise.all([first, second]), ['Spend by campaign', 'Spend by campaign'])
  assert.equal(await write('d'), 'Spend by campaign')
})

function appFixture(titles: (text: string) => Promise<string>) {
  const app = createApp({ cfg, version: 't', log: () => {}, titles } as unknown as Deps)
  return (body: unknown, auth = `Bearer ${TOKEN}`) =>
    app.request('/titles', {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
}

test('POST /titles answers the title, behind the bearer', async () => {
  const asked: string[] = []
  const post = appFixture(async (text) => {
    asked.push(text)
    return 'Meta CPA jump'
  })

  const answer = await post({ text: 'Why did Meta CPA jump?' })
  assert.equal(answer.status, 200)
  assert.deepEqual(await answer.json(), { title: 'Meta CPA jump' })
  assert.equal((await post({ text: 'x' }, 'Bearer wrong')).status, 401)
  assert.deepEqual(asked, ['Why did Meta CPA jump?'])
})

test('POST /titles refuses an empty, missing or oversized text without calling the model', async () => {
  const post = appFixture(async () => assert.fail('must not write a title'))
  assert.equal((await post({ text: '   ' })).status, 400)
  assert.equal((await post({})).status, 400)
  assert.equal((await post({ text: 'x'.repeat(4001) })).status, 400)
  assert.equal((await post({ text: 'hi', extra: 1 })).status, 400)
})

test("POST /titles passes the writer's busy and failure statuses on", async () => {
  const { HttpError } = await import('../src/types.ts')
  assert.equal(
    (
      await appFixture(async () => {
        throw new HttpError(503, 'busy', 'too many titles in flight')
      })({ text: 'hi' })
    ).status,
    503,
  )
  assert.equal(
    (
      await appFixture(async () => {
        throw new HttpError(502, 'internal', 'the title call failed')
      })({ text: 'hi' })
    ).status,
    502,
  )
})

test('with an agent user the title CLI starts through the spawner, in an empty folder that user can enter', async () => {
  const { statSync } = await import('node:fs')
  const calls: Call[] = []
  const agentUser = {
    user: 'claude-agent',
    home: '/home/claude-agent',
    claudeExecutable: '/home/claude-agent/.local/bin/claude',
    path: '/usr/bin:/bin',
    runDir: '/nonexistent',
  }
  const write = titleWriter({ ...cfg, agentUser } as Config, () => {}, fakeRun([success('A title')], calls))
  assert.equal(await write('hello'), 'A title')
  const { options } = calls[0]!
  assert.equal(options.pathToClaudeCodeExecutable, '/home/claude-agent/.local/bin/claude')
  assert.equal(typeof options.spawnClaudeCodeProcess, 'function')
  assert.equal(statSync(options.cwd as string).mode & 0o777, 0o755)
})
