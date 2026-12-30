// Claude Code sends the field `context_management` with each call by itself. An organization of Anthropic can have that feature off, and
// then refuses every call. This service sees the refusal in the first answer, and from then on starts Claude Code with the variable that
// leaves such fields out. The variable also turns off Claude Code's own tool search, so nobody else gets it.
// https://code.claude.com/docs/en/llm-gateway-protocol#disable-pre-release-capabilities

import type { Options, query, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { CONTEXT_MANAGEMENT, refusesOnlyContextManagement } from '@madison/errors'
import { withoutFileMentions } from './app-chats.ts'

/** In memory only: a new start of the service, another key or a new sign-in asks again. */
let left = false
/** Counts the keys and sign-ins: a refusal that comes late, of the one before, says nothing about the one that works now. */
let login = 0

export const forgetRefusedFeature = (): void => {
  left = false
  login += 1
}

/** How a Claude Code starts now. Whoever starts one keeps this with it, for `noteRefusedFeature`. */
export type FeatureStart = { without: boolean; login: number }
export const featureStart = (): FeatureStart => ({ without: left, login })

/** What the environment of Claude Code gets for it. */
export const refusedFeatureEnv = (): Record<string, string> => (left ? { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1' } : {})

/**
 * Whether the error is that refusal, of a Claude Code that sent the field: then the next start leaves it out, and the same work can go
 * once more. False for one that left the field out already, so nothing goes round in a circle.
 */
export function noteRefusedFeature(error: string, start: FeatureStart, log: (msg: string) => void): boolean {
  if (!refusesOnlyContextManagement(error) || start.without) return false
  if (start.login !== login) return true
  if (!left) log(`claude: ${CONTEXT_MANAGEMENT} was refused, left out from now on`)
  left = true
  return true
}

/** The error text of a result message; empty when the turn went well. */
export const resultError = (m: Extract<SDKMessage, { type: 'result' }>): string =>
  m.subtype === 'success' ? (m.is_error ? (m.result ?? '') : '') : m.errors.join('; ')

/**
 * The messages of one short turn. When that feature is refused, the turn runs once more without it, and only the second result is told.
 * `options` is asked at each try: the key can be another one by then. A short turn has no tools and needs no file, so an `@` in its text opens
 * none: the text of a title can be of an app (app-chats.ts).
 */
export async function* shortTurn(
  run: typeof query,
  { prompt: text, options }: { prompt: string; options: () => Options },
  log: (msg: string) => void,
): AsyncGenerator<SDKMessage, void> {
  const prompt = withoutFileMentions(text)
  let refused = false
  const start = featureStart()
  for await (const m of run({ prompt, options: options() })) {
    refused = m.type === 'result' && noteRefusedFeature(resultError(m), start, log)
    if (refused) break
    yield m
  }
  if (refused) yield* run({ prompt, options: options() })
}

/** The text of a message of the program, such as its own one for a refused login. */
export const messageText = (m: Extract<SDKMessage, { type: 'assistant' }>): string =>
  m.message.content.map((block) => (block.type === 'text' ? block.text : '')).join(' ')
