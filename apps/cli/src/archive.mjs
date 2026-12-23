// The release archive: download it from GitHub, check its list, and take out only the files that an install needs.
// Nothing else of the archive is written, and nothing outside the install folder: the folder's `.env` and `company/` are not in the list.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const REPO = 'zernio-dev/madison'
/** Where an archive may come from (after the redirects). */
const HOSTS = new Set(['github.com', 'codeload.github.com'])
const MAX_BYTES = 300 * 1024 * 1024

/** What an install takes from the archive: these files, and everything under these folders. */
const FILES = new Set([
  'compose.yaml',
  'scripts/setup',
  'scripts/backup',
  'scripts/restore',
  'scripts/backup-lib.sh',
  'scripts/backup_files.py',
  'scripts/new-owner',
  'scripts/new-owner.sql',
  '.env.example',
  'LICENSE',
  'NOTICE',
])
const FOLDERS = ['examples/company/', 'defaults/', 'docs/user/']
/** Without these the archive is not a Madison release. */
const REQUIRED = ['compose.yaml', 'scripts/setup', 'examples/company/madison.yaml']

/** The file that says: this folder was made by `madison` (the launcher), and which release it holds. scripts/setup reads it too. */
export const MARKER = '.madison-release'
/** The version that compose.yaml starts: `${MADISON_VERSION:-0.1.0}`. */
export const VERSION_IN_COMPOSE = /MADISON_VERSION:-(\d+\.\d+\.\d+)\}/

export class ArchiveError extends Error {}

/** The files of an install, as paths for `git archive` (release-files.mjs). */
export const INSTALL_PATHS = [...FILES, ...FOLDERS]

const wanted = (path) => FILES.has(path) || FOLDERS.some((folder) => path.startsWith(folder))

/**
 * What to take out of an archive, from its two lists (`tar -t` gives the names, `tar -tv` the types, in the same order).
 * Returns the member names of the files. Throws on a path that could leave the folder, and on a link or another special entry
 * inside the files that it takes.
 */
export function chooseMembers(names, types) {
  if (names.length !== types.length) throw new ArchiveError('The archive has a name that this program cannot read.')
  const members = []
  const found = new Set()
  let top = null
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    if (name.includes('\0') || name.startsWith('/') || name.split('/').includes('..')) {
      throw new ArchiveError(`The archive has an unsafe path: ${JSON.stringify(name)}`)
    }
    const slash = name.indexOf('/')
    if (slash < 0) continue
    const first = name.slice(0, slash)
    if (first.startsWith('-')) throw new ArchiveError('The archive has an unsafe path.')
    top ??= first
    if (first !== top) throw new ArchiveError('The archive has more than one top folder.')
    const path = name.slice(slash + 1)
    if (!path || !wanted(path)) continue
    if (types[i] === 'd') continue
    // GNU tar writes a name that is not ASCII, in the C locale, as \303\251. bsdtar takes `*` and `?` in a name as a pattern. Not in the files of an install.
    if (/[\\*?[\]]/.test(path))
      throw new ArchiveError(`The archive has a file name that this program does not take: ${JSON.stringify(path)}`)
    if (types[i] !== '-') throw new ArchiveError(`The archive has a link or a special file where Madison needs a file: ${path}`)
    members.push(name)
    found.add(path)
  }
  for (const path of REQUIRED) if (!found.has(path)) throw new ArchiveError('This archive is not a Madison release.')
  return members
}

const tar = (args, input) => {
  const out = spawnSync('tar', args, { input, maxBuffer: 256 * 1024 * 1024 })
  if (out.error?.code === 'ENOENT') throw new ArchiveError('The program `tar` is missing.')
  if (out.status !== 0) {
    const said = String(out.stderr ?? '')
      .trim()
      .split('\n')[0]
      ?.slice(0, 200)
    throw new ArchiveError(`The archive cannot be read${said ? `: ${said}` : '.'}`)
  }
  return out.stdout
}

const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/** Puts `file` (a path of the release, like `scripts/setup`) from the staging folder into `dir`. Not through a link of the install folder. */
function place(stage, dir, file) {
  const parts = file.split('/')
  for (let i = 1; i <= parts.length; i++) {
    if (isLink(join(dir, ...parts.slice(0, i))))
      throw new ArchiveError(
        `${join(dir, ...parts.slice(0, i))} is a link. Madison does not write through a link: remove it, or use another folder with --dir.`,
      )
  }
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  copyFileSync(join(stage, file), join(dir, file))
}

/** Removes a staging folder that this program made, and only such a folder. */
function dropStage(stage) {
  if (dirname(stage) === tmpdir() && basename(stage).startsWith('madison-stage-')) rmSync(stage, { recursive: true, force: true })
}

/** Reads the list of an archive and returns the member names that an install takes. Throws when the archive is not a safe Madison release. Writes nothing. */
export function inspect(buffer) {
  const names = tar(['-tzf', '-'], buffer).toString('utf8').split('\n').filter(Boolean)
  const types = tar(['-tvzf', '-'], buffer)
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line[0])
  return chooseMembers(names, types)
}

/**
 * Checks a downloaded archive, takes the files of an install out of it into a staging folder, checks them again there, and
 * puts them in `dir`: the marker first, `compose.yaml` last, so that a stop halfway is not taken for a finished install.
 * Returns `{ version, names }`.
 */
export function extract(buffer, dir) {
  const members = inspect(buffer)
  const stage = mkdtempSync(join(tmpdir(), 'madison-stage-'))
  try {
    tar(['-xzf', '-', '-C', stage, '--strip-components=1', ...members], buffer)
    const files = members.map((m) => m.slice(m.indexOf('/') + 1))
    // Whatever tar made: only plain files, inside the staging folder.
    for (const file of files)
      if (!lstatSync(join(stage, file)).isFile()) throw new ArchiveError(`The archive has a file that is not a plain file: ${file}`)
    const version = VERSION_IN_COMPOSE.exec(readFileSync(join(stage, 'compose.yaml'), 'utf8'))?.[1]
    if (!version) throw new ArchiveError('This archive is not a Madison release: compose.yaml has no version.')
    mkdirSync(dir, { recursive: true })
    if (isLink(join(dir, MARKER))) throw new ArchiveError(`${join(dir, MARKER)} is a link.`)
    writeFileSync(join(dir, MARKER), `${version}\n`)
    for (const file of files) if (file !== 'compose.yaml') place(stage, dir, file)
    place(stage, dir, 'compose.yaml')
    return { version, names: files }
  } finally {
    dropStage(stage)
  }
}

/** `get`, with words for a person when no answer comes. Node's fetch does not look at the proxy settings of the shell by itself. */
async function ask(get, url, options) {
  try {
    return await get(url, options)
  } catch {
    throw noAnswer(url)
  }
}

const noAnswer = (url) =>
  new ArchiveError(
    `I could not get ${url}. Check your internet connection, and run this again. Behind a company proxy, set NODE_USE_ENV_PROXY=1 first (it needs Node.js 24).`,
  )

/** The release that an archive holds, and the SHA-256 of each file that an install takes: `{ version, files: { path: hash } }`. */
export function contents(buffer) {
  const stage = mkdtempSync(join(tmpdir(), 'madison-stage-'))
  try {
    const { version, names } = extract(buffer, stage)
    const hash = (name) =>
      createHash('sha256')
        .update(readFileSync(join(stage, name)))
        .digest('hex')
    return { version, files: Object.fromEntries(names.sort().map((name) => [name, hash(name)])) }
  } finally {
    dropStage(stage)
  }
}

/**
 * Throws unless the archive is the release `version`. `files`: the hashes that the npm package has for its own release
 * (release-files.mjs); null when it has none for this one.
 */
export function check(buffer, version, files = null) {
  const got = contents(buffer)
  if (got.version !== version)
    throw new ArchiveError(`The download is Madison ${got.version}, and this needs ${version}. Nothing was changed.`)
  if (!files) return
  const wrong = [...new Set([...Object.keys(files), ...Object.keys(got.files)])].find((name) => files[name] !== got.files[name])
  if (wrong) throw new ArchiveError(`The download is not the release ${version}: ${wrong} is different. Nothing was changed.`)
}

/** The bytes of `url`, after the redirects, only from GitHub, and not more than a limit. */
export async function download(url, { fetch: get = fetch } = {}) {
  const res = await ask(get, url, { redirect: 'follow', signal: AbortSignal.timeout(5 * 60 * 1000) })
  if (!res.ok) throw new ArchiveError(`GitHub answered ${res.status} for ${url}`)
  if (res.url && !HOSTS.has(new URL(res.url).hostname)) throw new ArchiveError('The download came from a place that is not GitHub.')
  const length = Number(res.headers.get('content-length') ?? 0)
  if (length > MAX_BYTES) throw new ArchiveError('The download is too big.')
  const chunks = []
  let size = 0
  try {
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > MAX_BYTES) throw new ArchiveError('The download is too big.')
      chunks.push(chunk)
    }
  } catch (error) {
    // The connection ended in the middle.
    throw error instanceof ArchiveError ? error : noAnswer(url)
  }
  return Buffer.concat(chunks)
}

export const archiveUrl = (version) => `https://github.com/${REPO}/archive/refs/tags/v${version}.tar.gz`

/** The newest release: its version without the `v`. */
export async function latestVersion({ fetch: get = fetch } = {}) {
  const res = await ask(get, `https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30 * 1000),
  })
  if (!res.ok) throw new ArchiveError(`GitHub answered ${res.status} when asked for the newest release.`)
  const tag = String((await res.json()).tag_name ?? '')
  const m = /^v(\d+\.\d+\.\d+)$/.exec(tag)
  if (!m) throw new ArchiveError(`The newest release has a name that I do not know: ${tag}`)
  return m[1]
}
