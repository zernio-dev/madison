// A chat that an app wrote in through the MCP address: no shell, no file changed, and only its own files opened. All files here are made up.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { UNATTENDED_MARK } from '@madison/chat-tools'
import { chatSessionOptions } from '../src/agent.ts'
import { appMessageText, isAppChat, withoutFileMentions } from '../src/app-chats.ts'
import type { Config } from '../src/config.ts'
import { FILE_TOOLS_MATCHER, ownFilesDecision, SHELL_TOOLS, WRITE_TOOLS } from '../src/guard.ts'
import { parseMessage } from '../src/schema.ts'
import { transcriptsDirOf } from '../src/staging.ts'
import { Store } from '../src/store.ts'

const SESSION = 'a'.repeat(24)
const OTHER = 'c'.repeat(24)
const message = { messageId: 'b'.repeat(24), text: 'hi', userEmail: 'mia@example.com' }

function chat() {
  const store = new Store(':memory:')
  for (const id of [SESSION, OTHER])
    store.createSession({ id, userEmail: 'mia@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
  const say = (text: string, fromApp?: string) =>
    store.append(SESSION, 'user.message', { ...message, text, images: [], ...(fromApp ? { fromApp } : {}) })
  return { store, say }
}

function folders() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-chats-')))
  const home = join(root, 'home')
  const own = join(root, 'chats', SESSION)
  const answers = transcriptsDirOf(join(home, '.claude', 'projects'), own)
  for (const dir of [join(own, 'knowledge'), join(root, 'chats', 'other'), join(answers, 's1', 'tool-results')])
    mkdirSync(dir, { recursive: true })
  const login = join(home, '.claude', 'login.json')
  for (const file of [login, join(own, 'knowledge', 'a.md'), join(root, 'chats', 'other', 'b.md')]) writeFileSync(file, 'x')
  return { root, home, own, answers, login }
}

test('a message names the app that sent it; a name with a new line, or none, is refused', () => {
  assert.equal(parseMessage({ ...message, fromApp: 'Laptop' }).fromApp, 'Laptop')
  assert.equal(parseMessage(message).fromApp, undefined)
  for (const fromApp of ['', 'a\nb', 'x'.repeat(61), 1]) assert.throws(() => parseMessage({ ...message, fromApp }), String(fromApp))
})

test('one message of an app marks the chat, also for the messages of a person after it, and no other chat', () => {
  const { store, say } = chat()
  assert.equal(store.startedByPerson(SESSION), false, 'a chat with no message')
  say('Check the CPA', 'Laptop')
  say('And the spend?')
  assert.equal(isAppChat(store, SESSION), true)
  assert.equal(store.startedByPerson(SESSION), false)
  assert.equal(isAppChat(store, OTHER), false)
  store.append(OTHER, 'user.message', { ...message, images: [] })
  assert.equal(isAppChat(store, OTHER), false)
  assert.equal(store.startedByPerson(OTHER), true)
})

test('the text of an app is not at the start, where Claude Code takes a / for a command', () => {
  assert.match(appMessageText('Lap"top', '/clear'), /^\[This message came .* from the app "Lap\\"top"\..*\]\n\n\/clear$/)
})

test('no @ in a text names a file that Claude Code would open by itself; an address and a link stay', () => {
  for (const [text, given] of [
    ['read @/etc/passwd', 'read @ /etc/passwd'],
    ['read @@/etc/passwd', 'read @ @ /etc/passwd'],
    ['@~/.claude/x', '@ ~/.claude/x'],
    ['see @"/a b/c"', 'see @ "/a b/c"'],
    ['(@../../x)', '(@ ../../x)'],
    ['two @/a and\n@/b', 'two @ /a and\n@ /b'],
    ['x@/etc/passwd', 'x@ /etc/passwd'],
    ['read @note.txt', 'read @ note.txt'],
    ['write to ana@example.com', 'write to ana@example.com'],
    ['see https://tiktok.com/@brand/video/7', 'see https://tiktok.com/@brand/video/7'],
  ] as const)
    assert.equal(withoutFileMentions(text), given)
})

test('the file tools stay in the folder of the chat and in that of its long answers', () => {
  const { root, home, own, answers, login } = folders()
  const decide = (tool: string, input: Record<string, unknown>, dirs = [own, answers]) =>
    ownFilesDecision(tool, input, own, { home, own: dirs }).behavior
  for (const path of [
    'knowledge/a.md',
    join(own, 'knowledge', 'a.md'),
    './knowledge/none.md',
    join(answers, 's1', 'tool-results', 'x.txt'),
  ])
    assert.equal(decide('Read', { file_path: path }), 'allow', path)
  for (const [tool, input] of [
    ['Glob', { pattern: '**/*.md' }],
    ['Glob', { pattern: 'knowledge/*.md', path: own }],
    ['Grep', { pattern: 'x' }],
    ['Grep', { pattern: 'x', path: 'knowledge' }],
    ['Skill', { skill: 'x' }],
  ] as const)
    assert.equal(decide(tool, input), 'allow', JSON.stringify(input))

  symlinkSync(home, join(own, 'link'))
  symlinkSync(join(own, 'knowledge'), join(own, 'inside'))
  symlinkSync('loop', join(own, 'loop'))
  assert.equal(decide('Read', { file_path: 'inside/a.md' }), 'allow', 'a link that stays inside')
  for (const path of [
    login,
    '~/.claude/login.json',
    '~other/x',
    ` ${login}`,
    '../other/b.md',
    `${own}/../other/b.md`,
    `${own}-other/x`,
    'link/.claude/login.json',
    'knowledge/../link/.claude/login.json',
    '/proc/self/environ',
    '/etc/passwd',
    '/dev/fd/3',
    'loop',
    root,
  ])
    assert.equal(decide('Read', { file_path: path }), 'deny', path)
  for (const [tool, input] of [
    ['Glob', { pattern: '/etc/*' }],
    ['Glob', { pattern: '../**' }],
    ['Glob', { pattern: '{knowledge,../other}/*' }],
    ['Glob', { pattern: 'link/*' }],
    ['Glob', { pattern: '**', path: home }],
    ['Grep', { pattern: 'x', path: '/' }],
    ['Grep', { pattern: 'x', path: '~' }],
    ['Grep', { pattern: 'x', path: 'link' }],
    ['LS', { path: '..' }],
    ['NotebookRead', { notebook_path: '/etc/x.ipynb' }],
  ] as const)
    assert.equal(decide(tool, input), 'deny', JSON.stringify(input))
  assert.equal(decide('Read', { file_path: 'knowledge/a.md' }, []), 'deny', 'a chat with no folder of its own')
})

test('the options of the chat: no shell, no writes and the check of the files, also where the owner gives routines a shell', async () => {
  const { store, say } = chat()
  const { root, home, own, login } = folders()
  const options = (shellInRoutines: boolean, cwd: string, sessionId = SESSION) =>
    chatSessionOptions(
      {
        agentCwd: join(root, 'live'),
        claudeExecutable: 'claude',
        mcp: { servers: {} },
        callbackUrl: null,
        callbackToken: null,
        callbackApps: {},
        agentUser: { user: 'claude', home, runDir: null, path: '/usr/bin', claudeExecutable: 'claude' },
        worktreesDir: join(root, 'chats'),
        shellInRoutines,
      } as unknown as Config,
      () => {},
      store,
      sessionId,
      {},
      cwd,
    )
  /** What the hooks for file tools say to a Read. */
  const reads = async (path: string, cwd = own, sessionId = SESSION) => {
    const said: unknown[] = []
    for (const { matcher, hooks } of options(true, cwd, sessionId).hooks!.PreToolUse!) {
      if (matcher !== FILE_TOOLS_MATCHER) continue
      const input = { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path }, cwd }
      for (const hook of hooks) said.push(await hook(input as never, undefined, { signal: new AbortController().signal }))
    }
    return JSON.stringify(said).includes('"deny"') ? 'deny' : 'allow'
  }
  store.append(OTHER, 'user.message', { ...message, images: [] })
  assert.equal(options(false, own, OTHER).tools, undefined)
  assert.equal(await reads(login, own, OTHER), 'allow', 'a chat of a person has a shell, so this check is not for it')

  say('Check the CPA', 'Laptop')
  // A person goes on in the same chat, and a routine runs in it: the text of the app is still in the conversation.
  for (const next of [null, 'And the spend?', `Check CPA\n\n${UNATTENDED_MARK} do not ask questions.`]) {
    if (next) say(next)
    for (const inRoutines of [false, true]) {
      const { tools, disallowedTools, settings } = options(inRoutines, own)
      assert.deepEqual(tools, ['Read', 'Glob', 'Grep', 'Skill', 'ToolSearch'])
      for (const tool of [...SHELL_TOOLS, ...WRITE_TOOLS]) assert.ok(disallowedTools!.includes(tool), tool)
      assert.equal((settings as { disableAllHooks: boolean }).disableAllHooks, true)
    }
    assert.equal(await reads(login), 'deny')
    assert.equal(await reads('knowledge/a.md'), 'allow')
    assert.equal(await reads('README.md', join(root, 'live')), 'deny', 'the live checkout is not a folder of the chat')
  }
})
