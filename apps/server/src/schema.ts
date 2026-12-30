import { Ajv, type ValidateFunction } from 'ajv'
import { JOB_KINDS } from '@madison/jobs'
import { MAX_IMAGES_PER_MESSAGE } from './chat-images.ts'
import { MAX_IMAGE_BASE64_CHARS } from './images.ts'
import { invalid } from './types.ts'
import type { OpenConfirm } from './ad-change-results.ts'

export { fitJobResult, forModel, JOB_KINDS, type JobKind } from '@madison/jobs'

const ajv = new Ajv({ allErrors: false, strict: true })

const ID = { type: 'string', pattern: '^[0-9a-f]{24}$' } as const
// A person's email, or the internal id of the one owner of a self-hosted Madison (`LOCAL_OWNER_ID` in packages/core/madison/owner-identity.ts;
// this package does not import core). The id has no "@" on purpose, so it is never taken for an email address.
const EMAIL = { type: 'string', minLength: 3, maxLength: 320, pattern: '^([^\\s@]+@[^\\s@]+|local-owner)$' } as const
const MODE = { enum: ['default', 'plan'] } as const
const MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

function compile<T>(schema: object): (body: unknown) => T {
  const validate: ValidateFunction = ajv.compile(schema)
  return (body) => {
    if (!validate(body)) {
      const e = validate.errors?.[0]
      throw invalid(`${e?.instancePath || 'body'} ${e?.message ?? 'is invalid'}`)
    }
    return body as T
  }
}

export const isId = (value: string): boolean => /^[0-9a-f]{24}$/.test(value)

/** The first message of a chat; the app sends at most 2000 characters. */
export const parseTitle = compile<{ text: string; sessionId?: string }>({
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: { text: { type: 'string', minLength: 1, maxLength: 4000 }, sessionId: { type: 'string', minLength: 1, maxLength: 100 } },
})

export const parseRuleDraft = compile<{ text: string; userEmail: string; customerId: string; context: Record<string, unknown> }>({
  type: 'object',
  required: ['text', 'userEmail', 'customerId', 'context'],
  additionalProperties: false,
  properties: {
    // RULE_WORDS_MAX of rule-draft.ts.
    text: { type: 'string', minLength: 1, maxLength: 500 },
    userEmail: { type: 'string', minLength: 3, maxLength: 320 },
    customerId: { type: 'string', minLength: 1, maxLength: 64 },
    context: { type: 'object' },
  },
})

type ChatProvider = 'claude' | 'codex' | 'gemini' | 'openrouter'
const PROVIDER = { enum: ['claude', 'codex', 'gemini', 'openrouter'] } as const
/** A model id: never one that starts as a flag of a program. `[1m]` is Claude Code's own ending. */
const MODEL = { type: ['string', 'null'], pattern: '^[A-Za-z0-9][A-Za-z0-9._:/\\[\\]-]{0,99}$' } as const

export const parseCreateSession = compile<{
  id: string
  userEmail: string
  permissionMode?: 'default' | 'plan'
  provider?: ChatProvider
  model?: string | null
  app?: string
}>({
  type: 'object',
  required: ['id', 'userEmail'],
  additionalProperties: false,
  properties: {
    id: ID,
    userEmail: EMAIL,
    permissionMode: MODE,
    provider: PROVIDER,
    model: MODEL,
    // The app the session's events go to, by its name in the config (`callbackApps`); none is APP_CALLBACK_URL.
    app: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$' },
  },
})

export type MessageBody = {
  messageId: string
  text?: string
  images?: { data: string; mediaType: (typeof MEDIA_TYPES)[number] }[]
  /** One picture of a video, kept after the images. The agent does not get it. */
  stills?: { data: string; mediaType: (typeof MEDIA_TYPES)[number] }[]
  /** The files that the person added, as the web app checked them, and their list as the agent reads it. */
  files?: { name: string; type: string; size: number; url: string | null; until: string | null; image: number | null }[]
  filesNote?: string
  /** What the web app tells the agent with this message. The person does not see it. */
  note?: string
  /** The name of the app that sent the message with a key of this person (app-chats.ts). An older service refuses the field, on purpose. */
  fromApp?: string
  userEmail: string
}

const IMAGES = {
  type: 'array',
  maxItems: MAX_IMAGES_PER_MESSAGE,
  items: {
    type: 'object',
    required: ['data', 'mediaType'],
    additionalProperties: false,
    properties: { data: { type: 'string', minLength: 4, maxLength: MAX_IMAGE_BASE64_CHARS }, mediaType: { enum: MEDIA_TYPES } },
  },
}

export const parseMessage = compile<MessageBody>({
  type: 'object',
  required: ['messageId', 'userEmail'],
  additionalProperties: false,
  properties: {
    messageId: ID,
    text: { type: 'string', maxLength: 200_000 },
    images: IMAGES,
    stills: IMAGES,
    files: {
      type: 'array',
      maxItems: MAX_IMAGES_PER_MESSAGE,
      items: {
        type: 'object',
        required: ['name', 'type', 'size', 'url', 'until', 'image'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', maxLength: 200 },
          type: { type: 'string', maxLength: 100 },
          size: { type: 'integer', minimum: 0 },
          url: { type: ['string', 'null'], maxLength: 2000, pattern: '^https?://' },
          until: { type: ['string', 'null'], maxLength: 40 },
          image: { type: ['integer', 'null'], minimum: 0, maximum: MAX_IMAGES_PER_MESSAGE - 1 },
        },
      },
    },
    filesNote: { type: 'string', minLength: 1, maxLength: 60_000 },
    note: { type: 'string', minLength: 1, maxLength: 10_000 },
    fromApp: { type: 'string', pattern: '^[^\\u0000-\\u001f\\u007f]{1,60}$' },
    userEmail: EMAIL,
  },
})

const parseReplyRaw = compile<any>({
  type: 'object',
  required: ['kind'],
  oneOf: [
    {
      required: ['answers'],
      additionalProperties: false,
      properties: {
        kind: { const: 'question' },
        answers: { type: 'object', additionalProperties: { type: 'string', maxLength: 10_000 } },
        userEmail: EMAIL,
      },
    },
    {
      required: ['decision'],
      additionalProperties: false,
      properties: {
        kind: { const: 'permission' },
        decision: { enum: ['allow', 'deny'] },
        message: { type: 'string', maxLength: 10_000 },
        userEmail: EMAIL,
      },
    },
    {
      required: ['decision'],
      additionalProperties: false,
      properties: {
        kind: { const: 'plan' },
        decision: { enum: ['approve', 'reject'] },
        feedback: { type: 'string', maxLength: 10_000 },
        userEmail: EMAIL,
      },
    },
  ],
})

export const parseReply = (body: unknown): import('./types.ts').RequestReply => parseReplyRaw(body)

/** `seen`: the `version` of the `session.staged` that the person saw, for an approve. */
export const parseStagedDecision = compile<{ decision: 'approve' | 'reject'; userEmail?: string; seen?: string }>({
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: { decision: { enum: ['approve', 'reject'] }, userEmail: EMAIL, seen: { type: 'string', maxLength: 100 } },
})

const JOB_ID = { type: 'string', maxLength: 100, nullable: true } as const
/** As many changes as a person can confirm with one click. */
const CONFIRMS_MAX = 500

/** POST /ad-changes/:changeId. `seen`: the `version` of the change that the person saw, for an approve. */
export const parseAdChangeDecision = compile<{
  decision: 'approve' | 'reject'
  userEmail?: string
  seen?: string
}>({
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: {
    decision: { enum: ['approve', 'reject'] },
    userEmail: EMAIL,
    seen: { type: 'string', maxLength: 100 },
  },
})

/** POST /ad-change-batches: the changes that a person confirmed with one click, in the order to send them, each with the `version` that they saw. */
export const parseAdChangeBatch = compile<{ changes: { changeId: string; seen: string }[]; userEmail?: string }>({
  type: 'object',
  required: ['changes'],
  additionalProperties: false,
  properties: {
    changes: {
      type: 'array',
      minItems: 1,
      maxItems: CONFIRMS_MAX,
      items: {
        type: 'object',
        required: ['changeId', 'seen'],
        additionalProperties: false,
        properties: { changeId: ID, seen: { type: 'string', maxLength: 100 } },
      },
    },
    userEmail: EMAIL,
  },
})

/**
 * POST /ad-change-results and /ad-change-batches/stop: the confirms that had not ended, with the job of each one when it is known, and the batch
 * of one that was confirmed with others.
 */
export const parseAdChangeResults = compile<{ confirms: (OpenConfirm & { batchId?: string | null })[] }>({
  type: 'object',
  required: ['confirms'],
  additionalProperties: false,
  properties: {
    confirms: {
      type: 'array',
      maxItems: CONFIRMS_MAX,
      items: {
        type: 'object',
        required: ['changeId'],
        additionalProperties: false,
        properties: { changeId: ID, jobId: JOB_ID, batchId: { type: 'string', maxLength: 100, nullable: true } },
      },
    },
  },
})

/** POST /sessions/:id/rewind: the user message the chat goes back to (it and everything after it are removed). */
export const parseRewind = compile<{ messageId: string }>({
  type: 'object',
  required: ['messageId'],
  additionalProperties: false,
  properties: { messageId: ID },
})

export const parseMode = compile<{ permissionMode: 'default' | 'plan' }>({
  type: 'object',
  required: ['permissionMode'],
  additionalProperties: false,
  properties: { permissionMode: MODE },
})

/** The provider and the model that a person chose for a chat. `model` null: the provider's own. */
export const parseChatModel = compile<{ provider: ChatProvider; model: string | null }>({
  type: 'object',
  required: ['provider', 'model'],
  additionalProperties: false,
  properties: { provider: PROVIDER, model: MODEL },
})

/** What the owner does with the chosen model of OpenRouter. It names the model, so that a late click is never for another one. */
export const parseOpenRouterModel = compile<{ action: 'test' | 'read-only'; model: string }>({
  type: 'object',
  required: ['action', 'model'],
  additionalProperties: false,
  properties: { action: { enum: ['test', 'read-only'] }, model: { ...MODEL, type: 'string' } },
})

// ---- jobs: the kinds' params and result schemas are in @madison/jobs (packages/jobs/src/results.ts)

const paramValidators = new Map<string, ValidateFunction>()
const resultValidators = new Map<string, ValidateFunction>()
for (const [kind, def] of Object.entries(JOB_KINDS)) {
  paramValidators.set(kind, ajv.compile(def.params))
  resultValidators.set(kind, ajv.compile(def.result))
}

/** The app the agent writes back to (`callbackApps` in the config); none is APP_CALLBACK_URL. */
const APP = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$' } as const

const parseJobEnvelope = compile<{ id: string; kind: string; params: Record<string, unknown>; app?: string }>({
  type: 'object',
  required: ['id', 'kind', 'params'],
  additionalProperties: false,
  properties: { id: ID, kind: { type: 'string', maxLength: 64 }, params: { type: 'object' }, app: APP },
})

export function parseCreateJob(body: unknown): { id: string; kind: string; params: Record<string, unknown>; app?: string } {
  const job = parseJobEnvelope(body)
  const validate = paramValidators.get(job.kind)
  if (!validate) throw invalid(`unknown job kind "${job.kind.slice(0, 64)}"`)
  if (!validate(job.params)) {
    const e = validate.errors?.[0]
    throw invalid(`params${e?.instancePath ?? ''} ${e?.message ?? 'is invalid'}`)
  }
  return job
}

/** Returns null when the result matches the kind's schema, else a description of the first problem. */
export function checkJobResult(kind: string, result: unknown): string | null {
  const validate = resultValidators.get(kind)
  if (!validate) return `unknown job kind "${kind}"`
  if (validate(result)) return null
  const e = validate.errors?.[0]
  return `result${e?.instancePath ?? ''} ${e?.message ?? 'is invalid'}`
}
