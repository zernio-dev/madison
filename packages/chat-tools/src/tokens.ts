// What a person picks in the `/` and `@` menus of the chat, as it stands in a message, and the note about it that the model reads ahead of
// the message (docs/internals/agent-api.md, "Tokens in a message"). The agent service and the cloud's workspace object both use it.

export type Command = {
  name: string
  kind: 'skill' | 'tool'
  title: string
  description: string
  hint: string | null
  group: string
}
export type Reference = {
  ref: string
  kind: 'asset' | 'skill' | 'knowledge' | 'product'
  title: string
  description: string
  group: string
  mediaType: string | null
}

export const MEDIA_TYPES: Record<string, string> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
}

/** A row of the app's database a message points at: `@<kind>/<id>`, e.g. `@alert/65f0000000000000000000a1`. */
export type RecordRef = { ref: string; kind: string; id: string }

export type Picked = { commands: Command[]; references: Reference[]; records: RecordRef[] }

/** The records the chat can reference, by token prefix, and what each is. The tool `read_records` reads one. */
export const RECORD_KINDS: Record<string, string> = {
  alert: 'an alert Madison published',
  brief: 'a daily brief Madison wrote',
  digest: 'a digest of the changes the platform made',
  weekly: 'a weekly review Madison wrote',
  report: 'a sweep with its report (the numbers of a daily or weekly report)',
  signal: 'a monitoring finding (a signal), with its latest review',
  keyword: 'a keyword or search term of a weekly keyword audit',
  change: 'a change made in an ad account',
}

const RECORD_REF = /^([a-z]+)\/([a-f0-9]{24})$/

/** The record a reference names, or null when it is not `<kind>/<24 hex>` with a known kind. */
export function recordRef(raw: string): RecordRef | null {
  const match = RECORD_REF.exec(raw)
  if (!match || !Object.hasOwn(RECORD_KINDS, match[1]!)) return null
  return { ref: raw, kind: match[1]!, id: match[2]! }
}

const COMMAND_TOKEN = /(?:^|\s)\/([a-z0-9][a-z0-9_-]*)(?=\s|$)/g
const REFERENCE_TOKEN = /(?:^|\s)@([A-Za-z0-9][A-Za-z0-9._/-]*)/g
const TRAILING = '.,;:)'

/** From the end back, so that a long line of dots takes no longer than its length. */
function withoutTrailing(name: string): string {
  let end = name.length
  while (end > 0 && TRAILING.includes(name[end - 1]!)) end -= 1
  return name.slice(0, end)
}

/** The names after a `/` and the paths after an `@` of a message, each at the start or after whitespace. `bare`: without the punctuation after it. */
export function messageTokens(text: string): { commands: string[]; references: { raw: string; bare: string }[] } {
  return {
    commands: [...text.matchAll(COMMAND_TOKEN)].map((match) => match[1]!),
    references: [...text.matchAll(REFERENCE_TOKEN)].map((match) => ({ raw: match[1]!, bare: withoutTrailing(match[1]!) })),
  }
}

/** The file of a skill, in the agent's folder. */
export const skillFile = (name: string): string => `.claude/skills/${name}/SKILL.md`
const isText = (mediaType: string | null): boolean =>
  mediaType === null || mediaType.startsWith('text/') || mediaType === 'application/json'

/** One file per product: `@products/<slug>`. */
export const productFile = (ref: string): string => `knowledge/products/${ref.slice('products/'.length)}.md`

/** The note Claude reads ahead of the message, or null when the message picked nothing. */
export function tokenNote({ commands, references, records }: Picked): string | null {
  if (commands.length === 0 && references.length === 0 && records.length === 0) return null
  const lines: string[] = []
  for (const c of commands) {
    lines.push(
      c.kind === 'skill'
        ? `- Command /${c.name}: the skill "${c.title}". Read \`${skillFile(c.name)}\` and follow it for this message.`
        : `- Command /${c.name}: the tool \`mcp__madison__${c.name}\`. Use it for this message.`,
    )
  }
  for (const r of references) {
    if (r.kind === 'product')
      lines.push(
        `- Reference @${r.ref}: the product "${r.title}". Read \`${productFile(r.ref)}\` first: this message is about that product.`,
      )
    else if (r.kind === 'skill')
      lines.push(`- Reference @${r.ref}: the skill "${r.title}". Read \`${skillFile(r.ref.slice('skills/'.length))}\` and follow it.`)
    else if (isText(r.mediaType)) lines.push(`- Reference @${r.ref}: the file \`${r.ref}\` (${r.title}). Read it before answering.`)
    else
      lines.push(
        `- Reference @${r.ref}: the file \`${r.ref}\` (${r.title}, ${r.mediaType}). Not text to read: ${r.description || 'see its row in assets/INDEX.md'}`,
      )
  }
  for (const r of records) {
    lines.push(
      `- Reference @${r.ref}: ${RECORD_KINDS[r.kind]!}, id \`${r.id}\`. This message is about that record: read it with \`mcp__madison__read_records\` (\`ref\`: \`${r.ref}\`) before you answer.`,
    )
  }
  return [
    '[Note from the Madison chat, not written by the staff member. They picked these from the chat menus:',
    ...lines,
    'Their message follows as typed.]',
  ].join('\n')
}
