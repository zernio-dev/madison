// What Codex and Gemini keep of a chat that is deleted for good: each has the conversations of all chats in one folder of its own, so
// only the ids of this chat's conversations say which files go. Claude Code's files go with the chat's worktree (staging.ts, purge).

import { join } from 'node:path'
import { errorForLog } from '@madison/errors'
import { codexHome } from '../codex-login.ts'
import { HttpError } from '../types.ts'
import { codexEnv, type CodexServer, deleteCodexThreads, isCodexConversation } from './codex.ts'
import { codexBinOf } from './codex-env.ts'
import { startCodexRpc } from './codex-rpc.ts'
import { type GeminiHost, geminiSessionOf, isGeminiConversation, removeGeminiSession } from './gemini.ts'

export type ChatFilesOptions = {
  dataDir: string
  /** The runtimes that are up, or null: a chat can be from a runtime that Madison does not run on any more. */
  codex: Pick<CodexServer, 'runningRpcs'> | null
  gemini: Pick<GeminiHost, 'forgetChat'> | null
  log: (msg: string) => void
  /** For tests: starts the Codex of a delete. */
  startCodex?: typeof startCodexRpc
}

/** Said to the person who deletes the chat. `busy`, whose words the app shows as they are. */
const keptWords = (failed: ReadonlySet<string>, noCodex: boolean): string =>
  [
    noCodex ? 'Madison does not find Codex on this server, and it can still have files of this chat.' : null,
    !noCodex || failed.size > 1
      ? `Madison could not remove the files of this chat that are with ${[...failed].filter((name) => !noCodex || name !== 'Codex').join(' and ')}.`
      : null,
    'The chat stays in Deleted.',
    noCodex
      ? 'The person who runs Madison installs Codex again; then delete the chat again.'
      : 'Try again in a minute. If it fails again, the person who runs Madison finds the reason in the log of the agent service.',
  ]
    .filter((sentence) => sentence !== null)
    .join(' ')

/** Removes the files of `conversations` (a chat's own, the oldest first). One runtime that fails does not stop the other; then this fails. */
export async function removeChatFiles(conversations: readonly string[], opts: ChatFilesOptions): Promise<void> {
  if (!conversations.some((id) => isCodexConversation(id) || isGeminiConversation(id))) return
  const failed = new Set<string>()
  let noCodex = false
  const kept = (runtime: string, err: unknown) => {
    failed.add(runtime)
    opts.log(`${runtime} files not removed: ${errorForLog(err)}`)
  }
  const home = codexHome(opts.dataDir)
  try {
    await deleteCodexThreads(conversations, {
      server: opts.codex,
      home,
      // With no key: a delete calls no model.
      start: () =>
        (opts.startCodex ?? startCodexRpc)({
          bin: codexBinOf(process.env),
          env: codexEnv(home),
          cwd: home,
          clientVersion: 'delete',
        }),
    })
  } catch (err) {
    kept('Codex', err)
    const { code, syscall } = err as NodeJS.ErrnoException
    noCodex = code === 'ENOENT' && !!syscall?.startsWith('spawn')
  }
  for (const id of conversations.filter(isGeminiConversation).map(geminiSessionOf)) {
    try {
      if (opts.gemini) await opts.gemini.forgetChat(id)
      else removeGeminiSession(join(opts.dataDir, 'gemini'), id)
    } catch (err) {
      kept('Gemini', err)
    }
  }
  if (failed.size > 0) throw new HttpError(503, 'busy', keptWords(failed, noCodex))
}
