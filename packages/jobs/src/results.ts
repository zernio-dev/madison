// The params, the result schema and the input cap of each agent job kind (JOB_KINDS), and the two pure steps that a
// result goes through before it is checked: `forModel` (the schema as the structured-output API accepts it) and
// `fitJobResult` (text and lists cut to the schema's limits). Plain JSON schemas, no validator here: the agent service
// checks them with Ajv (apps/server/src/schema.ts), the app with its own schemas when it stores a result.

const ID = { type: 'string', pattern: '^[0-9a-f]{24}$' } as const

/** A string of at most `max` characters. */
const str = (max: number) => ({ type: 'string', maxLength: max }) as const
/** `schema` or null. anyOf is what the structured-output API understands for optional values. */
const nullable = (schema: object) => ({ anyOf: [{ type: 'null' }, schema] }) as const
const list = (items: object, max: number) => ({ type: 'array', maxItems: max, items }) as const
/** An object where every property is required and nothing else is allowed. */
const obj = (properties: Record<string, object>) => ({
  type: 'object',
  required: Object.keys(properties),
  additionalProperties: false,
  properties,
})

// Shared fragments of the job results. Keep in step with packages/core/madison/jobs/contract.ts.
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const
const CAMPAIGN_ID = { type: 'string', minLength: 1, maxLength: 64 } as const
/** One to ten finding ids joined by commas: job params travel as query strings, so the list is one string. */
const FINDING_IDS = { type: 'string', pattern: '^[0-9a-f]{24}(,[0-9a-f]{24}){0,9}$' } as const
/** The ad account a report job covers: a Google customer id (digits) or a Meta ad account id (`act_` + digits). */
const CUSTOMER_ID = { type: 'string', pattern: '^(act_)?[0-9]{1,20}$' } as const
/** Report params: the date, and the account when it is not the Google one (absent = Google). */
const reportParams = (date: string) => ({
  type: 'object',
  required: [date],
  additionalProperties: false,
  properties: { [date]: DATE, customerId: CUSTOMER_ID },
})
/** One reviewed finding: whether it matters, why, and a fix that is proposed, never applied. */
const REVIEW = obj({
  findingId: str(64),
  important: { type: 'boolean' },
  verdict: { enum: ['real', 'expected', 'noise'] },
  confidence: { type: 'number', minimum: 0, maximum: 1 },
  cause: str(200),
  explanation: str(800),
  proposedFix: nullable(obj({ action: str(200), target: str(120), rationale: str(300) })),
})
/** Something the ads owner could do: a label for the button, the change itself, the object and why. */
const ACTION = obj({ label: str(60), action: str(200), target: str(120), rationale: str(300) })
const IMPORTANCE = { enum: ['high', 'normal', 'low'] } as const
/** An alert: Madison's message about one condition. The app keys it by the signal, so the same condition rewrites one alert. */
const ALERT = obj({
  kind: { const: 'alert' },
  campaignId: nullable(CAMPAIGN_ID),
  findingIds: list(str(64), 10),
  title: str(120),
  body: str(2000),
  actions: list(ACTION, 3),
  importance: IMPORTANCE,
})
/**
 * The item of a report (the daily `brief`, the `weekly` review): the headline and what needs doing. Account-wide, so no
 * campaign and no finding ids. The sections are in the report, and the page shows no body, so none is asked for.
 */
const reportItem = (kind: string) =>
  obj({
    kind: { const: kind },
    campaignId: { type: 'null' },
    findingIds: { type: 'array', maxItems: 0, items: str(64) },
    title: str(120),
    actions: list(ACTION, 6),
    importance: IMPORTANCE,
  })
const FEED_ITEM = { alert: ALERT, brief: reportItem('brief'), weekly: reportItem('weekly') } as const
/** Madison's durable paragraph about a campaign; replaces the previous one. */
const NOTE = obj({ campaignId: CAMPAIGN_ID, note: str(600) })
const NUMBER_OR_NULL = nullable({ type: 'number' })
/** A campaign on the daily watchlist and why. */
const WATCH = obj({
  campaignId: CAMPAIGN_ID,
  concern: { enum: ['cpa', 'spend-no-conversions', 'budget-limited', 'rank-limited', 'ctr', 'volume', 'other'] },
  level: { enum: ['watch', 'act'] },
  reason: str(240),
  value: NUMBER_OR_NULL,
  reference: NUMBER_OR_NULL,
})
/** What a report says next to the figures the app renders itself. Only the daily report carries a watchlist. */
const reportWriteup = ({ watchlist }: { watchlist: boolean }) =>
  obj({
    noticing: list(str(200), 6),
    fyi: list(str(200), 5),
    ...(watchlist ? { watchlist: list(WATCH, 30) } : {}),
    campaigns: list(obj({ campaignId: CAMPAIGN_ID, read: str(200) }), 40),
    changes: list(str(140), 5),
  })
const REPORT = { daily: reportWriteup({ watchlist: true }), weekly: reportWriteup({ watchlist: false }) } as const

/** The narrowest change that stops a keyword or search term costing money. Never applied. */
const AUDIT_ACTION = obj({
  type: {
    enum: [
      'pause-keyword',
      'remove-keyword',
      'narrow-match-type',
      'negative-exact',
      'negative-phrase',
      'url-exclusion',
      'disable-stm',
      'add-keyword',
      'none',
    ],
  },
  level: { enum: ['campaign', 'ad-group', 'account'] },
  target: str(120),
})
/** Madison's audit of the keywords we bid on and the search terms they matched. Keep in step with the app's keywordAuditResultSchema. */
const AMOUNT_OR_NULL = nullable({ type: 'number', minimum: 0 })
const KEYWORD_AUDIT = obj({
  summary: str(6000),
  lostAmount: AMOUNT_OR_NULL,
  items: list(
    obj({
      itemId: ID,
      verdict: { enum: ['mistake', 'fine', 'watch'] },
      reason: str(240),
      lostAmount: AMOUNT_OR_NULL,
      action: nullable(AUDIT_ACTION),
    }),
    2000,
  ),
  proposals: list(obj({ ...ACTION.properties, campaignId: nullable(CAMPAIGN_ID), expectedEffect: str(200) }), 8),
  notes: list(NOTE, 20),
})

export type JobKind = {
  /** Params may only be ids, numbers or enums. No free text ever reaches the prompt. */
  params: object
  /** JSON schema the agent's structured output must match. */
  result: Record<string, unknown>
  /** The serialized input from the app is refused above this size (`invalid_request`); the app trims to the same cap. */
  maxInputChars: number
}

export const JOB_KINDS: Record<string, JobKind> = {
  // Hourly: the gate's candidates, or the findings staff asked about (`findingIds`); an alert only when a human needs to act today.
  'hourly-triage': {
    params: { type: 'object', additionalProperties: false, properties: { sweepId: ID, findingIds: FINDING_IDS } },
    maxInputChars: 120_000,
    result: obj({
      summary: str(600),
      findings: list(REVIEW, 100),
      feedItems: list(FEED_ITEM.alert, 10),
      notes: list(NOTE, 20),
    }),
  },
  // Daily: a snapshot of the last complete week: the reviews, exactly one brief plus alerts, the report, notes.
  'daily-review': {
    params: reportParams('date'),
    maxInputChars: 80_000,
    result: obj({
      findings: list(REVIEW, 100),
      feedItems: { type: 'array', maxItems: 12, items: { anyOf: [FEED_ITEM.brief, FEED_ITEM.alert] } },
      report: REPORT.daily,
      notes: list(NOTE, 30),
    }),
  },
  // Weekly: the same snapshot as one `weekly` item, the report without a watchlist, notes.
  'weekly-review': {
    params: reportParams('weekEnding'),
    maxInputChars: 80_000,
    result: obj({
      feedItem: FEED_ITEM.weekly,
      report: REPORT.weekly,
      notes: list(NOTE, 40),
    }),
  },
  // After the weekly sweep stored the week's keyword audit, and on "Ask Madison to review" from the Keywords tab.
  'keyword-audit': {
    params: obj({ auditId: ID }),
    maxInputChars: 120_000,
    result: KEYWORD_AUDIT,
  },
}

const SIZE_KEYWORDS = new Set(['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern'])

const jsonType = (value: unknown) => (value === null ? 'null' : typeof value)

/** The JSON type of the values of an `enum`: a list when they have more than one. */
function typeOfValues(values: unknown[]): string | string[] {
  const types = [...new Set(values.map(jsonType))]
  return types.length === 1 ? types[0]! : types
}

/** What can only be null, as a value that can be a text too: OpenAI's guide shows null beside another type, never alone. */
const ALWAYS_NULL = { anyOf: [{ type: 'null' }, { type: 'string' }], description: 'Always null.' }
const isNull = (schema: unknown) => (schema as { type?: unknown } | null)?.type === 'null'

/**
 * The schema as the structured-output API accepts it: a deep copy without the size and pattern keywords
 * it rejects. OpenAI asks for a `type` beside the values of an `enum`, and `const` is not in its list of supported types:
 * a fixed value goes out as an `enum` of one. Ajv validates the full schema afterwards (`checkJobResult`), so nothing is lost.
 */
export function forModel<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(forModel) as T
  if (schema === null || typeof schema !== 'object') return schema
  if (isNull(schema)) return structuredClone(ALWAYS_NULL) as T
  const out: Record<string, unknown> = {}
  const { const: only, enum: listed, type } = schema as { const?: unknown; enum?: unknown; type?: unknown }
  // An object here is a property with that name, not the word of a schema.
  const fixed = only !== undefined && (only === null || typeof only !== 'object')
  const values = fixed ? [only] : Array.isArray(listed) ? listed : null
  if (values && type === undefined) out.type = typeOfValues(values)
  for (const [key, value] of Object.entries(schema)) {
    if (SIZE_KEYWORDS.has(key)) continue
    if (key === 'const' && fixed) out.enum = values
    // In a union, null stands beside another type.
    else if ((key === 'anyOf' || key === 'oneOf') && Array.isArray(value))
      out[key] = value.map((branch) => (isNull(branch) ? { ...branch } : forModel(branch)))
    else out[key] = forModel(value)
  }
  // The limits still reach the model as words, so it writes to them instead of finding out from Ajv.
  const { maxLength, maxItems } = schema as { maxLength?: number; maxItems?: number }
  if (typeof maxLength === 'number') out.description = `At most ${maxLength} characters.`
  if (typeof maxItems === 'number' && maxItems > 0) out.description = `At most ${maxItems} items.`
  return out as T
}

type Node = {
  maxLength?: number
  maxItems?: number
  items?: Node
  properties?: Record<string, Node>
  anyOf?: Node[]
  type?: string
  const?: unknown
}

/** The anyOf branch `value` belongs to: null to the null branch, an object to the one whose `const` properties it matches. */
function branchOf(branches: Node[], value: unknown): Node | undefined {
  if (value === null) return branches.find((b) => b.type === 'null')
  return branches.find(
    (b) =>
      b.type !== 'null' &&
      Object.entries(b.properties ?? {}).every(([k, p]) => !('const' in p) || (value as Record<string, unknown>)?.[k] === p.const),
  )
}

/** `text` cut to `max` characters at a word boundary, ending in an ellipsis. */
function clip(text: string, max: number): string {
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

function fit(schema: Node, value: unknown, path: string, trimmed: string[]): unknown {
  if (schema.anyOf) {
    const branch = branchOf(schema.anyOf, value)
    return branch ? fit(branch, value, path, trimmed) : value
  }
  if (schema.type === 'null' && value !== null) {
    trimmed.push(`${path || '/'} (only null)`)
    return null
  }
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) {
    trimmed.push(`${path || '/'} (${value.length} > ${schema.maxLength} chars)`)
    return clip(value, schema.maxLength)
  }
  if (Array.isArray(value)) {
    let list = value
    if (schema.maxItems !== undefined && list.length > schema.maxItems) {
      trimmed.push(`${path || '/'} (${list.length} > ${schema.maxItems} items)`)
      list = list.slice(0, schema.maxItems)
    }
    return schema.items ? list.map((item, i) => fit(schema.items!, item, `${path}/${i}`, trimmed)) : list
  }
  if (value && typeof value === 'object' && schema.properties) {
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) }
    for (const [key, sub] of Object.entries(schema.properties)) if (key in out) out[key] = fit(sub, out[key], `${path}/${key}`, trimmed)
    return out
  }
  return value
}

/**
 * The model cannot be held to the size limits (see `forModel`), so text over a limit is clipped, lists over a limit are
 * cut and a value that can only be null is made null, before Ajv checks the result: a review is not thrown away over one
 * long line. Returns what was trimmed, for the log.
 */
export function fitJobResult(kind: string, result: unknown): { result: unknown; trimmed: string[] } {
  const def = JOB_KINDS[kind]
  if (!def) return { result, trimmed: [] }
  const trimmed: string[] = []
  return { result: fit(def.result as Node, result, '', trimmed), trimmed }
}
