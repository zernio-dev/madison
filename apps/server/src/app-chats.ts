// The chats that another program wrote in, through Madison's MCP address (the web app's `/mcp`). A person made the key of that program, but
// nobody at Madison reads its message before the agent does, and a key can be stolen. So such a chat has no shell, changes no file, opens
// only its own files, opens no web page and does no web search (`APP_CHATS_NO_WEB`). This is so for the messages of a person after it too:
// the text of the app stays in the conversation, so the limits do too.
// An app writes only in a chat that an app started (`APP_CHATS_ONLY`), so the chat of a person never loses its shell.

import type { Store } from './store.ts'

export const APP_CHATS_ONLY = 'A person started this chat, so an app only reads it. Start a new chat.'

/**
 * An address can carry data out, and a page can steer the model. So no address goes out from here without an Allow: not to a page, not to a
 * search, and not to Zernio, which opens some of them.
 */
export const APP_CHATS_NO_WEB =
  'An app wrote in this chat, so it opens no web address and does no web search. Work with the ad accounts, the brain and the reports. Say in your answer what you left out, and a person can ask for it in a chat of their own in Madison.'

/** Whether an app ever wrote in the chat. A message that a later edit cut out counts too. */
export const isAppChat = (store: Store, sessionId: string): boolean => store.hasMessageFromApp(sessionId)

/**
 * An `@` that names a file: Claude Code would read that file into the message by itself, before any hook sees it. Each `@` counts, also the
 * second one of `@@/a`. Wider than what Claude Code takes: before a path or a quote every `@`, and before any other word one that no
 * letter stands before, so that `ana@example.com` stays. One right after a `/` is never a mention: it is in a link (`tiktok.com/@brand/video/7`).
 */
const FILE_MENTION = /(?<!\/)(?:@(?=["'`~]|\.\.|\S*[/\\])|(?<!\w)@(?=\S))/g

/** For every text that goes to Claude Code in a chat that an app wrote in (`submit` in agent.ts), and in a short turn, such as the title of a chat (`shortTurn`). */
export const withoutFileMentions = (text: string): string => text.replace(FILE_MENTION, '@ ')

/**
 * The text of an app's message as the agent gets it. The first line says where it comes from, so the text is never at the start, where
 * Claude Code takes `/` for a command of its own. The event keeps the text as it was sent. File mentions go out later (`withoutFileMentions`).
 */
export const appMessageText = (app: string, text: string): string =>
  `[This message came through Madison's MCP address, from the app ${JSON.stringify(app)}. In this chat you have no shell, change no file and open no web page. An ad change that you prepare, and a card, wait for a person in Madison: say so when you make one.]\n\n${text}`

/** What starts work outside of the chat, with a text that the app can have written: there a chat has a shell again, and none of these limits. */
const STARTS_WORK: readonly string[] = ['launch_chat', 'create_routine', 'edit_routine']

/** Why Madison's own tool `name` (without its server) does not run in this chat; null when it may. No card is shown for it. */
export const appChatRefusal = (store: Store, sessionId: string, name: string): string | null =>
  STARTS_WORK.includes(name) && isAppChat(store, sessionId)
    ? `${name} is not available in a chat that an app wrote in. Say what you would do, and a person can ask for it in a chat of their own in Madison.`
    : null
