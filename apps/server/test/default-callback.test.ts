import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callbackTargetOf, readDefaultCallback } from '../src/config.ts'

const APPS = { madison: { baseUrl: 'https://madison.test', token: 'madison-token' } }
const ZERNIO = { APP_CALLBACK_URL: 'https://zernio.test/', MADISON_AGENT_CALLBACK_TOKEN: 'zernio-token' }

test('without DEFAULT_CALLBACK_APP the default app is APP_CALLBACK_URL with its own token', () => {
  assert.deepEqual(readDefaultCallback({ ...ZERNIO }, APPS), {
    callbackUrl: 'https://zernio.test',
    callbackToken: 'zernio-token',
    defaultCallbackApp: null,
  })
})

test('DEFAULT_CALLBACK_APP=madison makes the app `madison` the default app, with its URL and token, whatever APP_CALLBACK_URL says', () => {
  const d = readDefaultCallback({ ...ZERNIO, DEFAULT_CALLBACK_APP: 'madison' }, APPS)
  assert.deepEqual(d, { callbackUrl: 'https://madison.test', callbackToken: 'madison-token', defaultCallbackApp: 'madison' })
  // A session or job that names no app then goes to that app.
  assert.deepEqual(callbackTargetOf({ ...d, callbackApps: APPS }, null), { baseUrl: 'https://madison.test', token: 'madison-token' })
  assert.deepEqual(callbackTargetOf({ ...d, callbackApps: APPS }, 'madison'), { baseUrl: 'https://madison.test', token: 'madison-token' })
})

test('DEFAULT_CALLBACK_APP naming an app that is not configured stops the service at startup', () => {
  assert.throws(
    () => readDefaultCallback({ ...ZERNIO, DEFAULT_CALLBACK_APP: 'madison' }, {}),
    /DEFAULT_CALLBACK_APP is madison, which is not a configured callback app/,
  )
  assert.throws(() => readDefaultCallback({ ...ZERNIO, DEFAULT_CALLBACK_APP: 'elsewhere' }, APPS), /DEFAULT_CALLBACK_APP is elsewhere/)
})

test('an empty DEFAULT_CALLBACK_APP is the same as none, and no APP_CALLBACK_URL means no default app', () => {
  assert.deepEqual(readDefaultCallback({ DEFAULT_CALLBACK_APP: ' ' }, APPS), {
    callbackUrl: null,
    callbackToken: null,
    defaultCallbackApp: null,
  })
})
