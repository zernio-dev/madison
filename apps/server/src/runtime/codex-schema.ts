// The output schema of a Codex turn (`turn/start` `outputSchema`): Codex sends it to the model as strict structured
// output, which takes only objects whose every property is required and that allow no other property. A schema made for
// Claude Code (zod's, with optional properties and oneOf) is made strict here, and the answer is brought back to it.

type Schema = Record<string, unknown>

/** Limits that strict structured output may refuse; the caller checks the answer against the full schema after. */
const DROPPED = new Set([
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'default',
])

const isSchema = (v: unknown): v is Schema => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Values, not schemas: copied as they are, never walked. */
const VALUES = new Set(['enum', 'const', 'examples'])
/** Words with a plain value that strict structured output takes. */
const PLAIN = new Set(['type', 'description', 'title', '$schema'])

/** True when `schema` takes null. */
function allowsNull(schema: unknown): boolean {
  if (!isSchema(schema)) return false
  const { type } = schema
  if (type === 'null' || (Array.isArray(type) && type.includes('null'))) return true
  if (schema.const === null || (Array.isArray(schema.enum) && schema.enum.includes(null))) return true
  const branches = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined
  return Array.isArray(branches) && branches.some(allowsNull)
}

/**
 * `schema` as strict structured output takes it: every object closed (`additionalProperties: false`) with every property
 * required, an optional property that does not take null made nullable, `oneOf` as `anyOf`, and no limits (DROPPED: the
 * caller checks them after). A deep copy; `fromStrict` removes the nulls it adds from an answer. Throws on a shape it cannot
 * bring back (references, tuples, maps, a type list with an object), so a new schema is never sent changed without notice.
 */
export function strictSchema(schema: unknown, at = '#'): unknown {
  if (!isSchema(schema)) throw new Error(`strictSchema: ${at} is not a schema`)
  for (const word of ['$ref', '$defs', 'definitions', 'prefixItems', 'patternProperties'])
    if (word in schema) throw new Error(`strictSchema: ${at} has ${word}, which this conversion does not take`)
  if (Array.isArray(schema.items)) throw new Error(`strictSchema: ${at} has items as a list (a tuple)`)
  if (isSchema(schema.additionalProperties)) throw new Error(`strictSchema: ${at} is a map (additionalProperties is a schema)`)
  if (Array.isArray(schema.type) && schema.type.includes('object'))
    throw new Error(`strictSchema: ${at} has a type list with object: use anyOf`)
  const out: Schema = {}
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'properties' || key === 'required' || key === 'additionalProperties' || DROPPED.has(key)) continue
    if (VALUES.has(key)) out[key] = value
    else if (key === 'anyOf' || key === 'oneOf') {
      if (!Array.isArray(value)) throw new Error(`strictSchema: ${at}/${key} is not a list`)
      out.anyOf = value.map((branch, i) => strictSchema(branch, `${at}/${key}/${i}`))
    } else if (key === 'items') out.items = strictSchema(value, `${at}/items`)
    else if (PLAIN.has(key) && !isSchema(value)) out[key] = value
    // allOf, not, if/then/else, contains and the rest: strict output does not take them, and a copy would not be strict.
    else throw new Error(`strictSchema: ${at} has ${key}, which this conversion does not take`)
  }
  if (isSchema(schema.properties) || schema.type === 'object') {
    const properties = isSchema(schema.properties) ? schema.properties : {}
    const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : [])
    out.type = 'object'
    out.properties = Object.fromEntries(
      Object.entries(properties).map(([name, sub]) => {
        const strict = strictSchema(sub, `${at}/properties/${name}`)
        return [name, required.has(name) || allowsNull(sub) ? strict : { anyOf: [strict, { type: 'null' }] }]
      }),
    )
    out.required = Object.keys(properties)
    out.additionalProperties = false
  }
  return out
}

/** The object branches of a union, nested unions included. */
const objectBranches = (branches: unknown[]): Schema[] =>
  branches.flatMap((b) => {
    if (!isSchema(b)) return []
    const nested = (b.anyOf ?? b.oneOf) as unknown[] | undefined
    if (Array.isArray(nested)) return objectBranches(nested)
    return b.type === 'object' || isSchema(b.properties) ? [b] : []
  })

/** Whether `value` is not the one value that `schema` allows: a `const`, or an `enum` of one (forModel). */
function isAnother(schema: unknown, value: unknown): boolean {
  if (!isSchema(schema)) return false
  if ('const' in schema) return value !== schema.const
  return Array.isArray(schema.enum) && schema.enum.length === 1 && value !== schema.enum[0]
}

/**
 * The one object branch of `branches` that `value` is, by its properties with one fixed value. None when no branch or more than one
 * matches: the value is then left as it is, and the caller's check decides.
 */
function branchFor(branches: unknown[], value: unknown): Schema | undefined {
  if (!isSchema(value)) return undefined
  const matching = objectBranches(branches).filter((b) =>
    Object.entries((b.properties ?? {}) as Record<string, unknown>).every(([name, sub]) => !isAnother(sub, value[name])),
  )
  return matching.length === 1 ? matching[0] : undefined
}

/** An answer to `strictSchema(schema)` brought back to `schema`: a null that strictSchema allowed for an optional property is left out. */
export function fromStrict(value: unknown, schema: unknown): unknown {
  if (!isSchema(schema)) return value
  if (Array.isArray(value)) return isSchema(schema.items) ? value.map((v) => fromStrict(v, schema.items)) : value
  if (!isSchema(value)) return value
  const branches = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined
  if (Array.isArray(branches)) {
    const branch = branchFor(branches, value)
    return branch ? fromStrict(value, branch) : value
  }
  if (!isSchema(schema.properties)) return value
  const properties = schema.properties
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : [])
  const out: Record<string, unknown> = {}
  for (const [name, v] of Object.entries(value)) {
    const sub = properties[name]
    if (v === null && sub !== undefined && !required.has(name) && !allowsNull(sub)) continue
    out[name] = sub === undefined ? v : fromStrict(v, sub)
  }
  return out
}
