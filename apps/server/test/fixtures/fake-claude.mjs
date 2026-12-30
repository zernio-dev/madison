// A stand-in for the claude CLI: it speaks enough of the Agent SDK's protocol for one turn, and answers as the file
// `login` in FAKE_CLAUDE_DIR says: ok, none, expired or bad-key. The messages are what the CLI 2.1.346 sent for a missing,
// an expired and a wrong credential. Each start and each message is one line in the file `calls`, and the
// arguments of each start are one line in `starts`, and what each message says is one line in `said`.
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dir = process.env.FAKE_CLAUDE_DIR
const login = () => readFileSync(join(dir, 'login'), 'utf8').trim()
const record = (line) => appendFileSync(join(dir, 'calls'), `${line}\n`)

const STATUS = {
  ok: { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' },
  expired: { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' },
  'bad-key': { loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' },
  none: { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' },
}
const REFUSALS = {
  none: { text: 'Not logged in · Please run /login', status: null },
  expired: { text: 'Failed to authenticate: OAuth session expired and could not be refreshed', status: null },
  'bad-key': { text: 'Invalid API key · Fix external API key', status: 401 },
}

if (process.argv.includes('auth')) {
  record('status')
  const status = STATUS[login()]
  console.log(JSON.stringify(status))
  process.exit(status.loggedIn ? 0 : 1)
}

record('start')
appendFileSync(join(dir, 'starts'), `${JSON.stringify(process.argv.slice(2))}\n`)
const started = login()
const send = (message) => process.stdout.write(`${JSON.stringify({ session_id: 'sdk-1', uuid: `u-${Math.random()}`, ...message })}\n`)
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    const { subtype } = message.request
    const response =
      subtype === 'mcp_status'
        ? { mcpServers: [] }
        : subtype === 'initialize'
          ? { commands: [], agents: [], models: [], account: {}, output_style: 'default', available_output_styles: [] }
          : {}
    return send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })
  }
  if (message.type !== 'user') return
  record('message')
  appendFileSync(join(dir, 'said'), `${JSON.stringify(message.message.content)}\n`)
  send({ type: 'system', subtype: 'init', mcp_servers: [], tools: [], model: 'fake', permissionMode: 'default', apiKeySource: 'none' })
  // A process keeps the login it started with, so only a new one sees a sign-in.
  const refusal = REFUSALS[started]
  const text = refusal?.text ?? 'Hello.'
  send({
    type: 'assistant',
    parent_tool_use_id: null,
    ...(refusal ? { error: 'authentication_failed' } : {}),
    message: { id: `m-${Math.random()}`, role: 'assistant', model: refusal ? '<synthetic>' : 'fake', content: [{ type: 'text', text }] },
  })
  send({
    type: 'result',
    subtype: 'success',
    is_error: Boolean(refusal),
    result: text,
    api_error_status: refusal?.status ?? null,
    num_turns: 1,
    duration_ms: 1,
    duration_api_ms: 1,
    total_cost_usd: refusal ? 0 : 0.01,
    usage: { input_tokens: 1, output_tokens: 1 },
    ...(refusal ? {} : { structured_output: { summary: 'Nothing to do.', findings: [], feedItems: [], notes: [] } }),
  })
})
