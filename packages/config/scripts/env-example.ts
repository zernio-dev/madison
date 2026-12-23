/**
 * Makes `.env.example` (in the root of the repository) from the schema: the variables with the tag `example`. Run it after a
 * change of the schema: `pnpm --filter @madison/config env-example`. With `--check` it writes nothing, and exits 1 when
 * the file is not what the schema makes; a test does the same.
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { itemsWithTag, readSchema, type SchemaItem } from '../src/schema.ts'

export const EXAMPLE_PATH = join(import.meta.dirname, '..', '..', '..', '.env.example')
const WIDTH = 128

/** Words in lines of at most WIDTH characters, each after `prefix`. */
function wrap(text: string, prefix: string): string[] {
  const lines: string[] = []
  let line = prefix
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line.length > prefix.length && line.length + 1 + word.length > WIDTH) {
      lines.push(line)
      line = prefix
    }
    line += (line.length > prefix.length ? ' ' : '') + word
  }
  if (line.length > prefix.length) lines.push(line)
  return lines
}

/** The text of `.env.example` for these schema items. */
export function makeExample(items: SchemaItem[] = readSchema()): string {
  const example = itemsWithTag('example', items)
  const out = [
    '# Settings of a self-hosted Madison. `scripts/setup` makes `.env` from this file: docs/user/self-hosting.md has the steps.',
    '# `.env` holds secrets: keep it out of git, and out of the company folder.',
    '# This file is made from packages/config/.env.schema, where every setting is described. Change the schema, then run',
    '# `pnpm --filter @madison/config env-example`.',
  ]
  for (const item of example.filter((one) => !one.tags.includes('generated'))) {
    out.push('', ...wrap(item.description, '# '), `#${item.name}=${item.value}`)
  }
  const generated = example.filter((one) => one.tags.includes('generated'))
  out.push('', ...wrap('Secrets that `scripts/setup` makes and writes below. Keep a copy of this file in a safe place.', '# '))
  for (const item of generated) out.push(...wrap(`${item.name}: ${item.description}`, '# '))
  return `${out.join('\n')}\n`
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = makeExample()
  if (process.argv.includes('--check')) {
    if (readFileSync(EXAMPLE_PATH, 'utf8') !== text) {
      console.error('.env.example is not what packages/config/.env.schema makes: run `pnpm --filter @madison/config env-example`')
      process.exit(1)
    }
  } else {
    writeFileSync(EXAMPLE_PATH, text)
  }
}
