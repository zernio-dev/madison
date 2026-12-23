import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mcpEnv, readListenHost, zernioKeyNote, zernioKeyOf } from '../src/config.ts'
import { loadMcpServers } from '../src/mcp.ts'

test('the service listens on loopback unless MADISON_AGENT_HOST says every address', () => {
  assert.equal(readListenHost({}), '127.0.0.1')
  assert.equal(readListenHost({ MADISON_AGENT_HOST: ' ' }), '127.0.0.1')
  assert.equal(readListenHost({ MADISON_AGENT_HOST: '0.0.0.0' }), '0.0.0.0')
  assert.throws(() => readListenHost({ MADISON_AGENT_HOST: 'madison.example.com' }), /MADISON_AGENT_HOST must be/)
  assert.throws(() => readListenHost({ MADISON_AGENT_HOST: '0.0.0.0:8787' }), /MADISON_AGENT_HOST must be/)
})

test('the Zernio key is from MCP_ZERNIO_API_KEY, else from ZERNIO_API_KEY, and the log names the variable only', () => {
  const both = { ZERNIO_API_KEY: 'value-new', MCP_ZERNIO_API_KEY: 'value-old' }
  for (const [env, key, note] of [
    [{ MCP_ZERNIO_API_KEY: 'value-old', ZERNIO_API_KEY: '' }, 'value-old', 'the Zernio key is from MCP_ZERNIO_API_KEY'],
    [{ ZERNIO_API_KEY: 'value-new', MCP_ZERNIO_API_KEY: '' }, 'value-new', 'the Zernio key is from ZERNIO_API_KEY'],
    [
      both,
      'value-old',
      'warning: MCP_ZERNIO_API_KEY and ZERNIO_API_KEY are both set and differ: the Zernio key is from MCP_ZERNIO_API_KEY',
    ],
    [{ ...both, ZERNIO_API_KEY: 'value-old' }, 'value-old', 'the Zernio key is from MCP_ZERNIO_API_KEY'],
    [{}, null, null],
  ] as const) {
    assert.equal(zernioKeyOf(env), key)
    assert.equal(zernioKeyNote(env), note)
  }
  // The MCP server of the agent gets the same key.
  assert.match(JSON.stringify(loadMcpServers(undefined, mcpEnv(both)).servers.zernio), /value-old/)
  for (const name of ['ZERNIO_API_KEY', 'MCP_ZERNIO_API_KEY']) {
    assert.match(JSON.stringify(loadMcpServers(undefined, mcpEnv({ [name]: 'fake-key' })).servers.zernio), /fake-key/)
  }
  assert.ok(loadMcpServers(undefined, mcpEnv({})).skipped.zernio)
})
