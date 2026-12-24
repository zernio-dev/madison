import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { chmodSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliLaunch } from './agent-user.ts'
import { type CodexServer, codexOnce } from './runtime/codex.ts'
import { geminiHostOf, geminiOnce, type GeminiSource } from './runtime/gemini.ts'

/** A Codex server, or a getter read at each call: a runtime chosen while the service runs (the page's choice). */
export type CodexSource = CodexServer | (() => CodexServer | null) | null
export const codexServerOf = (source: CodexSource): CodexServer | null => (typeof source === 'function' ? source() : source)
import type { Config } from './config.ts'
import { cleanTitle, TITLE_PROMPT, titlePrompt } from '@madison/chat-tools'
import { childEnv } from './guard.ts'
import { shortTurn } from './refused-feature.ts'
import { HttpError } from './types.ts'

const TITLE_TIMEOUT_MS = 15_000
/** On Gemini a title runs on the chat model, with the chat's system prompt: it takes longer than Claude's small model. */
const GEMINI_TITLE_TIMEOUT_MS = 45_000
/** Each title is a short CLI process: a cap keeps a burst of new chats from crowding the chat sessions out of memory. */
const MAX_TITLES_IN_FLIGHT = 2

/** One turn of the small model with no tools, MCP servers, project settings or saved session. The caller gives an empty `cwd`. */
export function smallTurnOptions(cfg: Config, onStderr: (line: string) => void, log: (msg: string) => void): Options {
  return {
    ...cliLaunch(cfg, onStderr, log),
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {},
    tools: [],
    canUseTool: async () => ({ behavior: 'deny', message: 'This call uses no tools.' }),
    model: cfg.titleModel,
    maxTurns: 1,
    persistSession: false,
    env: childEnv(),
  }
}

export type TitleWriter = (text: string) => Promise<string>
type Run = typeof query

/**
 * Writes a chat title with the same Claude login as the chats: one turn with a small model, no tools, no MCP servers, no
 * project settings or CLAUDE.md (an empty temporary cwd), and no saved session. Madison has no Anthropic API key.
 * On a Codex install (`codex`, or a getter of it read at each title), Codex writes it: one turn on a thread that it does not keep, with no tools. On a Gemini install
 * (`gemini`, or a getter of it read at each title), the Gemini CLI writes it: one turn in a session with no tools, closed after it.
 */
export function titleWriter(
  cfg: Config,
  log: (msg: string) => void,
  run: Run = query,
  codexSource: CodexSource = null,
  geminiSource: GeminiSource = null,
): TitleWriter {
  let inFlight = 0
  // An empty folder of its own: no CLAUDE.md, skills or settings around the call.
  let cwd: string | undefined
  return async (text) => {
    if (inFlight >= MAX_TITLES_IN_FLIGHT) throw new HttpError(503, 'busy', 'too many titles in flight')
    // Before the slot is taken: a failed mkdtemp must not hold a slot for good.
    if (cwd === undefined) {
      const dir = mkdtempSync(join(tmpdir(), 'madison-titles-'))
      // The agent user (AGENT_USER) must enter it; it stays empty.
      if (cfg.agentUser) chmodSync(dir, 0o755)
      cwd = dir
    }
    const codex = codexServerOf(codexSource)
    const gemini = geminiHostOf(geminiSource)
    inFlight++
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), gemini && !codex ? GEMINI_TITLE_TIMEOUT_MS : TITLE_TIMEOUT_MS)
    try {
      if (codex) {
        const title = cleanTitle(await codexOnce(codex, { cwd, instructions: TITLE_PROMPT, text, effort: 'low', signal: abort.signal }))
        if (!title) throw new HttpError(502, 'internal', 'the title call answered no title')
        return title
      }
      if (gemini) {
        // The CLI's system prompt is the chat's: the message is marked as data, and the task said again after it.
        const title = cleanTitle(
          await geminiOnce(gemini, {
            instructions: TITLE_PROMPT,
            text: titlePrompt(text),
            signal: abort.signal,
          }),
        )
        if (!title) throw new HttpError(502, 'internal', 'the title call answered no title')
        return title
      }
      const options = (): Options => ({
        ...smallTurnOptions(cfg, (line) => log(`titles: claude stderr: ${line.slice(0, 500)}`), log),
        cwd,
        systemPrompt: TITLE_PROMPT,
        abortController: abort,
      })
      const q = shortTurn(run, { prompt: text, options }, log)
      for await (const m of q) {
        if (m.type !== 'result') continue
        if (m.subtype !== 'success' || m.is_error) throw new HttpError(502, 'internal', 'the title call failed')
        const title = cleanTitle(m.result)
        if (!title) throw new HttpError(502, 'internal', 'the title call answered no title')
        return title
      }
      throw new HttpError(502, 'internal', abort.signal.aborted ? 'the title call timed out' : 'the title call ended without a result')
    } catch (err) {
      if (err instanceof HttpError) {
        log(`titles: ${err.message}`)
        throw err
      }
      log(`titles: ${abort.signal.aborted ? 'timed out' : (err as Error).message}`)
      throw new HttpError(502, 'internal', abort.signal.aborted ? 'the title call timed out' : 'the title call failed')
    } finally {
      clearTimeout(timer)
      inFlight--
    }
  }
}
