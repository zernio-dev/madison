import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The schema file: the one place where every setting of Madison is described. */
export const SCHEMA_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '.env.schema')

export type SchemaItem = {
  name: string
  /** What stands after the `=`: the default, or the example. */
  value: string
  /** The comment above the item, without its decorator lines. */
  description: string
  /** The decorator lines above the item, as written. */
  decorators: string
  /** Who reads it (the `@tag`): `server`, `web`, `scheduler`, `compose` and so on. */
  tags: string[]
  sensitive: boolean
}

/**
 * The items of the schema, in file order. This reads only the part of varlock's format that the schema uses: a block of `#`
 * lines right above a `NAME=value` line. A blank line ends a block. Varlock itself checks the values (index.ts).
 */
export function readSchema(text = readFileSync(SCHEMA_PATH, 'utf8')): SchemaItem[] {
  const items: SchemaItem[] = []
  let block: string[] = []
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) {
      block.push(line)
      continue
    }
    const item = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if (item) {
      const decorators = block.filter((comment) => /^#\s*@/.test(comment))
      const description = block.filter((comment) => !/^#\s*@/.test(comment)).map((comment) => comment.replace(/^#\s?/, ''))
      const joined = decorators.join(' ')
      items.push({
        name: item[1]!,
        value: item[2]!.trim(),
        description: description.join(' ').trim(),
        decorators: decorators.map((comment) => comment.replace(/^#\s*/, '')).join(' '),
        tags: [...joined.matchAll(/@tag\(([^)]*)\)/g)].flatMap(([, list]) => list!.split(',').map((tag) => tag.trim())).filter(Boolean),
        sensitive: /@sensitive(?!=false)/.test(joined),
      })
    }
    block = []
  }
  return items
}

/** The items that carry a tag. */
export const itemsWithTag = (tag: string, items = readSchema()): SchemaItem[] => items.filter((item) => item.tags.includes(tag))
