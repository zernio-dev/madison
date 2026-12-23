import { Ajv, type ValidateFunction } from 'ajv'
import { JOB_KINDS } from '@madison/jobs'
import { MAX_IMAGE_BASE64_CHARS } from './images.ts'
import { invalid } from './types.ts'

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
export const parseTitle = compile<{ text: string }>({
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: { text: { type: 'string', minLength: 1, maxLength: 4000 } },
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

export const parseCreateSession = compile<{
  id: string
  userEmail: string
  permissionMode?: 'default' | 'plan'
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
    model: { type: ['string', 'null'], pattern: '^[A-Za-z0-9._\\[\\]-]{1,100}$' },
    // The app the session's events go to, by its name in the config (`callbackApps`); none is APP_CALLBACK_URL.
    app: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$' },
  },
})

export type MessageBody = {
  messageId: string
  text?: string
  images?: { data: string; mediaType: (typeof MEDIA_TYPES)[number] }[]
  userEmail: string
}

export const parseMessage = compile<MessageBody>({
  type: 'object',
  required: ['messageId', 'userEmail'],
  additionalProperties: false,
  properties: {
    messageId: ID,
    text: { type: 'string', maxLength: 200_000 },
    images: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        required: ['data', 'mediaType'],
        additionalProperties: false,
        properties: { data: { type: 'string', minLength: 4, maxLength: MAX_IMAGE_BASE64_CHARS }, mediaType: { enum: MEDIA_TYPES } },
      },
    },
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

/** POST /ad-changes/:changeId. `seen`: the `version` of the change that the person saw, for an approve. */
export const parseAdChangeDecision = compile<{ decision: 'approve' | 'reject'; userEmail?: string; seen?: string }>({
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: { decision: { enum: ['approve', 'reject'] }, userEmail: EMAIL, seen: { type: 'string', maxLength: 100 } },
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
