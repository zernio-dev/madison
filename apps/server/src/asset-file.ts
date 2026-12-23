// One file of the agent's assets folder, for the web app's Assets view (docs/internals/agent-api.md › GET /brain/asset), and the text of one file
// of the Brain map (GET /brain/text). Read only.
// The folder can hold anything a company puts in it, so a file leaves the machine only when its whole path is plain:
// under assets/, no symlink on the way, nothing hidden, a known type and a size the page can show.

import { closeSync, constants, fstatSync, openSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { extname, join } from 'node:path'
import { MEDIA_TYPES } from './catalog.ts'
import { invalid, notFound } from './types.ts'

// The web app has the same limit and list (packages/core/madison/brain/asset-files.ts); a test there compares them.
const ASSETS = 'assets'
export const MAX_ASSET_BYTES = 10 * 1024 * 1024
const SERVED = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf', '.md', '.txt', '.json'])

/** An SVG or a PDF can hold scripts: opened on its own, it runs none, loads nothing and has no origin. */
const ASSET_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
}

export type AssetFile = { data: Buffer<ArrayBuffer>; headers: Record<string, string> }

/** `assets/a/b.png`, spelled the one way the brain map spells it; a hidden name also covers `.` and `..`. */
function isAssetPath(path: string): boolean {
  const [first, ...rest] = path.split('/')
  return first === ASSETS && rest.length > 0 && !/[\\\0]/.test(path) && rest.every((name) => name !== '' && !name.startsWith('.'))
}

/** The real path of the open file, from the kernel, so a folder swapped for a symlink during the open shows. Without /proc (macOS): of what is at `file` now. */
function openedPath(fd: number, file: string): string {
  try {
    return readlinkSync(`/proc/self/fd/${fd}`)
  } catch {
    return realpathSync(file)
  }
}

/** The bytes of the plain file at `path` under `root`, or its size when that is over `max`. A 404 for all that is no such file, a symlink on the way too. */
function readPlainFile(root: string, path: string, max: number, missing: string): { data: Buffer<ArrayBuffer> } | { tooBig: number } {
  let file: string
  let fd: number
  try {
    file = join(realpathSync(root), path)
    // Refuses a symlink as the last name, and does not wait on a pipe. The folders on the way are checked below.
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    throw notFound(missing)
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || openedPath(fd, file) !== file) throw notFound(missing)
    return st.size > max ? { tooBig: st.size } : { data: readFileSync(fd) }
  } finally {
    closeSync(fd)
  }
}

/** The file at `path` (`assets/...`) under `root`. Throws the 400 or 404 the route answers. */
export function readAssetFile(root: string, path: string): AssetFile {
  if (!isAssetPath(path)) throw invalid('path must name a file under assets/')
  const ext = extname(path).toLowerCase()
  if (!SERVED.has(ext)) throw invalid(`a file of this type is not served (only ${[...SERVED].map((e) => e.slice(1)).join(', ')})`)
  const read = readPlainFile(root, path, MAX_ASSET_BYTES, 'no such asset')
  if ('tooBig' in read) throw invalid(`the file is over ${MAX_ASSET_BYTES / 1024 / 1024} MB`)
  const type = MEDIA_TYPES[ext]!
  return {
    data: read.data,
    headers: {
      ...ASSET_HEADERS,
      'Content-Type': type.startsWith('text/') ? `${type}; charset=utf-8` : type,
      'Content-Length': String(read.data.length),
    },
  }
}

/** The biggest text that the Brain page shows: the web app has the same limit (packages/core/madison/brain/company-files-types.ts). */
const MAX_TEXT_BYTES = 1024 * 1024

export type BrainText =
  | { kind: 'text'; path: string; size: number; markdown: true; content: string }
  | { kind: 'binary' | 'too_big'; path: string; size: number }

/** The text of one Markdown file of the map. `path` is compared with the ids of `nodes` and never used before that: the map decides what can be read. */
export function readBrainText(root: string, path: string, nodes: ReadonlyArray<{ id: string; kind: string }>): BrainText {
  const node = nodes.find(({ id, kind }) => id === path && kind !== 'job')
  if (!node?.id.endsWith('.md')) throw notFound('no such file on the map')
  const read = readPlainFile(root, node.id, MAX_TEXT_BYTES, 'no such file on the map')
  if ('tooBig' in read) return { kind: 'too_big', path, size: read.tooBig }
  const size = read.data.length
  try {
    if (read.data.includes(0)) return { kind: 'binary', path, size }
    return { kind: 'text', path, size, markdown: true, content: new TextDecoder('utf-8', { fatal: true }).decode(read.data) }
  } catch {
    return { kind: 'binary', path, size }
  }
}
