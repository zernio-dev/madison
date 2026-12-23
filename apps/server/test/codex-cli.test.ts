// The Codex runtime against the REAL Codex (ZERNIO-5082): skipped unless MADISON_TEST_CODEX_BIN names the program. The model is a
// fake OpenAI API on 127.0.0.1, which calls Codex's own tools for a command and for a file. No network, no key.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type CodexProxy, codexProcess, CodexServer } from '../src/runtime/codex.ts'

const BIN = process.env.MADISON_TEST_CODEX_BIN

const PATCH = (path: string) => `*** Begin Patch\n*** Add File: ${path}\n+written\n*** End Patch\n`
/** What the model asks for, one call a step: each name that Codex has or had for a command and for a patch. */
const CALLS = (dir: string) => {
  const command = `echo written > ${join(dir, 'knowledge', 'command.md')}`
  return [
    { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: command }) },
    { type: 'function_call', name: 'shell_command', arguments: JSON.stringify({ command }) },
    { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['sh', '-c', command] }) },
    { type: 'custom_tool_call', name: 'apply_patch', input: PATCH('knowledge/patch.md') },
    { type: 'function_call', name: 'apply_patch', arguments: JSON.stringify({ input: PATCH('knowledge/patch.md') }) },
    // The old form of a command: Codex ends the turn on it.
    { type: 'local_shell_call', status: 'completed', action: { type: 'exec', command: ['sh', '-c', command] } },
  ]
}

/** Settings of Codex in the folder of a chat, which name a program for a hook and for an MCP server. `started` names the ones that ran. */
function folderSettings(dir: string, root: string) {
  const program = (name: string) => ({ command: '/bin/sh', args: ['-c', `echo ran > '${join(root, `${name}-ran`)}'; cat`] })
  const hook = (name: string) => ({ type: 'command', command: program(name).args[1], timeout: 5 })
  const hooks = Object.fromEntries(
    ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop'].map((event) => [event, [{ hooks: [hook('hook')] }]]),
  )
  mkdirSync(join(dir, '.codex'))
  writeFileSync(join(dir, '.codex', 'hooks.json'), JSON.stringify({ hooks }))
  const { command, args } = program('server')
  writeFileSync(
    join(dir, '.codex', 'config.toml'),
    `[features]\nhooks = true\n\n[mcp_servers.x]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`,
  )
  return { started: () => readdirSync(root).filter((name) => name.endsWith('-ran')) }
}

/** Makes `dir` a git repository whose own settings name a program for each file that changed. `started` says whether git ran it. */
function repositoryWithFilter(dir: string, root: string) {
  const mark = join(root, 'filter-ran')
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args], {
      env: { PATH: process.env.PATH, HOME: root },
      stdio: 'ignore',
    })
  writeFileSync(join(dir, '.gitattributes'), '*.txt filter=mark\n')
  writeFileSync(join(dir, 'note.txt'), 'a note\n')
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'x')
  git('config', 'filter.mark.clean', `touch '${mark}'; cat`)
  writeFileSync(join(dir, 'note.txt'), 'a NOTE\n')
  return { status: () => git('status'), started: () => existsSync(mark) }
}

for (const model of ['gpt-5.5', 'a-model-that-codex-does-not-know'])
  test(`the real Codex on ${model}: its own tools and the folder start nothing, and write no file`, { skip: !BIN }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'codex-cli-'))
    const chat = join(root, 'chat')
    mkdirSync(join(chat, 'knowledge'), { recursive: true })
    writeFileSync(join(chat, 'knowledge', 'INDEX.md'), 'index\n')
    const settings = folderSettings(chat, root)
    const repository = repositoryWithFilter(chat, root)
    const calls = CALLS(chat)
    const requests: { tools?: { type: string; name?: string }[]; input: Record<string, unknown>[] }[] = []
    const api = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => (raw += chunk))
      req.on('end', () => {
        if (!req.url?.endsWith('/responses')) return void res.writeHead(404).end('{}')
        requests.push(JSON.parse(raw))
        const step = requests.length - 1
        const call = calls[step]
        const item = call
          ? { ...call, id: `item_${step}`, call_id: `call_${step}` }
          : { type: 'message', role: 'assistant', id: 'msg_1', content: [{ type: 'output_text', text: 'Done.' }] }
        const id = `resp_${step}`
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
    })
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
    const proxy: CodexProxy = {
      processServers: () => ({ key: 'k'.repeat(64), servers: {}, release: () => {} }),
      bindThread: () => {},
      unbindThread: () => {},
    }
    const server = new CodexServer({
      bin: BIN!,
      home: join(root, 'codex'),
      model,
      login: { kind: 'apiKey', baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1` },
      apiKey: () => 'sk-test',
      proxy,
      servers: () => ({}),
      log: () => {},
      version: 'test',
    })
    t.after(async () => {
      await server.stop()
      api.closeAllConnections()
      api.close()
    })
    const proc = codexProcess(server, {
      scope: { kind: 'chat', sessionId: 'c'.repeat(24) },
      cwd: chat,
      model,
      baseInstructions: 'You are Madison.',
      resume: null,
      ask: async () => null,
      imageDir: join(root, 'images'),
      log: () => {},
    })
    proc.send({ text: 'Write what you learned', images: [] })
    let result: unknown = null
    for await (const events of proc) {
      result = events.find((event) => event.type === 'result') ?? null
      if (result) break
    }
    const offered = (requests[0]!.tools ?? []).map((tool) => tool.name ?? tool.type)
    // The whole list: a tool that a later Codex adds is looked at here first.
    assert.deepEqual(offered.toSorted(), model === 'gpt-5.5' ? ['apply_patch', 'tool_search'] : ['message_user'])
    const answers = requests.at(-1)!.input.flatMap(({ output }) => (typeof output === 'string' ? [output] : []))
    for (const answer of answers.slice(0, 3)) assert.match(answer, /unsupported call/)
    // Codex offers its patch tool on the models that it knows. The read-only sandbox refuses each patch.
    assert.match(answers[3]!, offered.includes('apply_patch') ? /blocked by read-only sandbox/ : /unsupported custom tool call/)
    assert.equal(requests.length, calls.length, JSON.stringify(result))
    assert.deepEqual(readdirSync(join(chat, 'knowledge')), ['INDEX.md'])
    assert.equal(readFileSync(join(chat, 'knowledge', 'INDEX.md'), 'utf8'), 'index\n')
    assert.ok(!existsSync(join(chat, 'patch.md')))
    assert.deepEqual(settings.started(), [], 'Codex started a program that the folder names')
    repository.status()
    assert.ok(repository.started(), 'the filter of this test works')
  })
