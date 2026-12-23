// Where a shell command works: the folders that hold keys, and what a path in the command means from the folder it runs in.

import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * A `[…]` of a file pattern that starts at `at`: where it ends, and whether it is read as any one character. A set with `!`, `^`,
 * a range or `[:alpha:]`, `[=a=]`, `[.a.]` in it counts as any character: to refuse is the safe side. Null when it has no end.
 */
function bracketOf(pattern: string, at: number): { end: number; any: boolean; chars: string } | null {
  let i = at + 1
  const negated = pattern[i] === '!' || pattern[i] === '^'
  if (negated) i++
  // A `]` that comes first is a character of the set.
  if (pattern[i] === ']') i++
  while (i < pattern.length) {
    if (pattern[i] === '[' && ':=.'.includes(pattern[i + 1] ?? ' ')) {
      const end = pattern.indexOf(`${pattern[i + 1]}]`, i + 2)
      if (end >= 0) {
        i = end + 2
        continue
      }
    }
    if (pattern[i] === ']') {
      const chars = pattern.slice(at + 1, i)
      return { end: i, any: negated || /\[[:=.]|-/.test(chars), chars }
    }
    i++
  }
  return null
}

/** Whether a file pattern of the shell (`*`, `?`, `[ab]`) matches a name. */
export function globMatches(pattern: string, name: string): boolean {
  let reached = new Set([0])
  for (let i = 0; i < pattern.length && reached.size > 0; i++) {
    const sign = pattern[i]!
    const next = new Set<number>()
    if (sign === '*') {
      for (let at = Math.min(...reached); at <= name.length; at++) next.add(at)
    } else {
      const bracket = sign === '[' ? bracketOf(pattern, i) : null
      for (const at of reached) {
        const c = name[at]
        if (c !== undefined && (sign === '?' || (bracket === null ? c === sign : bracket.any || bracket.chars.includes(c))))
          next.add(at + 1)
      }
      if (bracket) i = bracket.end
    }
    reached = next
  }
  return reached.has(name.length)
}

const parts = (path: string): string[] => path.split('/').filter(Boolean)

/** Folders and files with keys. `*` is any name. */
const KEY_PLACES: string[][] = [
  ...[parts(homedir()), ['home', '*'], ['Users', '*']].flatMap((home) => [
    [...home, '.config'],
    [...home, 'secrets'],
  ]),
  // The env file of the service, when it is not in `.config`: in the image, and by its setting.
  ['etc', 'madison-agentd'],
  ...(process.env.MADISON_AGENTD_ENV_FILE ? [parts(process.env.MADISON_AGENTD_ENV_FILE)] : []),
]
/** A folder by its name and, when a link is on the way, by the path that it resolves to. */
function pathsOf(dir: string): string[][] {
  const path = resolve(dir)
  try {
    const real = realpathSync(path)
    if (real !== path) return [parts(path), parts(real)]
  } catch {}
  return [parts(path)]
}
/** Where the service keeps the history of the chats and the logins of other runtimes. */
export const dataFolder = (): string => process.env.DATA_DIR || join(homedir(), '.local', 'share', 'madison-agentd')

let workFolders: readonly string[] = []
/** The folders that the agent works in, as the config has them (`workFoldersOf`): open to its shell also inside the data folder. */
export function openToShell(folders: readonly string[]): void {
  workFolders = folders
}
let serviceFolders: { key: string; closed: string[][]; open: string[][] } | null = null
/**
 * `closed`: the service's data folder, by its name and by where it is. `open`: the folders that the agent works in, which can be in it.
 */
function foldersOfService(): { closed: string[][]; open: string[][] } {
  const key = [dataFolder(), ...workFolders].join('\0')
  if (serviceFolders?.key !== key) serviceFolders = { key, closed: pathsOf(dataFolder()), open: workFolders.flatMap(pathsOf) }
  return serviceFolders
}
/** Whether a path is in a folder of the service and not in one that the agent works in or, for a search, above one. */
function inServiceFolder(names: readonly string[], wholeFolder: boolean): boolean {
  const { closed, open } = foldersOfService()
  if (wholeFolder && closed.some((place) => names.length < place.length && names.every((name, i) => means(name, place[i]!)))) return true
  const deepest = (places: string[][], same: (part: string, name: string) => boolean): number =>
    Math.max(
      0,
      ...places
        .filter((place) => names.length >= place.length && place.every((name, i) => same(names[i]!, name)))
        .map((place) => place.length),
    )
  // A pattern can mean a folder with a login, but it does not name one that the agent works in.
  return deepest(closed, means) > deepest(open, (part, name) => part === name)
}

/** The git settings of a code mirror, under a home (`.local/share/madison-repos/<name>/.git/config`). */
const MIRROR_CONFIG = ['.local', 'share', 'madison-repos', '*', '.git', 'config']
/** A path that is the git settings file of a code mirror. */
const isMirrorConfig = (names: string[]): boolean =>
  [parts(homedir()), ['home', '*'], ['Users', '*']].some((home) => {
    const all = [...home, ...MIRROR_CONFIG]
    return names.length >= all.length && all.every((name, i) => name === '*' || means(names[i]!, name))
  })

/** The homes: the one of this service, any other under `/home` or `/Users`, and the one of root. */
const HOMES = [parts(homedir()), ['home', '*'], ['Users', '*'], ['root']]
/** Names directly in a home that hold a login. A backup copy of one of the two files holds the same login. */
const HOME_SECRET_FILE = /^\.(?:ssh|claude\.json|git-credentials)(?:[.~_-][^/]*)?$/
/** What a pattern is tried on: each name with the endings of a backup or a temporary copy. */
const HOME_SECRETS = ['.ssh', '.claude.json', '.git-credentials'].flatMap((name) =>
  ['', '.backup', '.bak', '.old', '.tmp', '.tmp.1', '~', '.corrupted.1'].map((ending) => name + ending),
)
/**
 * A name directly in a home that holds a login: `.ssh` (private keys, and a key can have any name there), `.claude.json` (the
 * Claude login) and `.git-credentials` (the saved passwords of git). `part` can have signs of a file pattern.
 */
export function isHomeSecret(part: string): boolean {
  if (HOME_SECRET_FILE.test(part)) return true
  const pattern = part.slice(0, 60)
  return /[*?[]/.test(part) && part.startsWith('.') && HOME_SECRETS.some((name) => globMatches(pattern, name))
}
/** The login of Claude Code in its folder (OAuth tokens), and the backups of its settings: the Read tool denies them as well. */
const CLAUDE_LOGIN = ['.credentials.json', 'backups']
/** The login file of Claude Code by its name, wherever it is: `$CLAUDE_CONFIG_DIR/.credentials.json`, also as a copy. */
export const isClaudeLoginName = (name: string): boolean =>
  /^\.credentials\.json(?:[.~_-][^/]*)?$/.test(name) ||
  (/[*?[]/.test(name) &&
    name.startsWith('.') &&
    ['.credentials.json', '.credentials.json.bak'].some((file) => globMatches(name.slice(0, 60), file)))
/** A name in the Claude folder that holds its login or backups. `part` can have signs of a file pattern. */
const isClaudeLogin = (part: string): boolean => isClaudeLoginName(part) || CLAUDE_LOGIN.some((file) => means(part, file))
/** The names at `at` of a path, below a home: a login. */
const isLoginAt = (names: readonly string[], at: number): boolean =>
  isHomeSecret(names[at] ?? '') || (means(names[at] ?? '', '.claude') && isClaudeLogin(names[at + 1] ?? ''))
/** A path in or under one of those names, in any home. */
const holdsLogin = (names: string[]): boolean =>
  HOMES.some((home) => {
    if (!home.every((name, i) => i >= names.length || name === '*' || means(names[i]!, name))) return false
    if (names.length > home.length && isHomeSecret(names[home.length]!)) return true
    // `~/.claude/.credentials.json`; the folder itself too, as a search through it and a command that runs in it finds the file.
    const claude = names.length > home.length && means(names[home.length]!, '.claude')
    return claude && (names.length === home.length + 1 ? true : isClaudeLogin(names[home.length + 1]!))
  })

/** A search through one of these reads the settings of programs, the memory of processes, or all of a user's files. */
const SYSTEM = ['etc', 'proc', 'root']

/** `part` can have signs of a file pattern. As in the shell, such a pattern means a name with a dot in front only when it has one too. */
const means = (part: string, name: string): boolean =>
  part === name || (/[*?[]/.test(part) && part.startsWith('.') === name.startsWith('.') && globMatches(part.slice(0, 60), name))

/** Whether a path is in a place with keys or, for a search through the whole folder, above one. */
export function holdsKeys(path: string, wholeFolder: boolean): boolean {
  let names = parts(path)
  const all = names.indexOf('**')
  if (all >= 0) {
    names = names.slice(0, all)
    wholeFolder = true
  }
  if (wholeFolder && (names.length === 0 || SYSTEM.some((name) => means(names[0]!, name)))) return true
  if (!wholeFolder && isMirrorConfig(names)) return true
  if (holdsLogin(names) || inServiceFolder(names, wholeFolder)) return true
  return KEY_PLACES.some(
    (place) =>
      (wholeFolder || names.length >= place.length) &&
      place.every((name, i) => i >= names.length || name === '*' || means(names[i]!, name)),
  )
}

/** `../../.config/x`, or `*\/.config/x` for `$DIR/.config/x`: it can be the folder of a home, wherever the command runs. */
export function leadsToKeys(path: string): boolean {
  const names = parts(path)
  const first = names.findIndex((name) => name !== '..' && name !== '.')
  if (names[0] === '*' && (names[1] === '.config' || isLoginAt(names, 1))) return !path.startsWith('/')
  return (
    first > 0 &&
    names[0] === '..' &&
    (means(names[first]!, '.config') || isLoginAt(names, first) || (means(names[first]!, 'secrets') && names.length > first + 1))
  )
}

/** The folders that a command can run in. `unknown`: also one that its text does not tell. */
export type Folders = { paths: string[]; unknown: boolean }

/** What a path means in each of the folders, or null when that cannot be told. A variable in it must be filled in before. */
export function resolvePath(path: string, folders: Folders): string[] | null {
  const home = homedir()
  const full = path
    .replace(/^file:\/\//, '')
    .replace(/^(?:~(?=\/|$)|\$HOME\b|\$\{HOME\})/, home)
    .replace(/^~([\w-]+)/, '/home/$1')
    .replace(/^(?:\$(?:OLD)?PWD\b|\$\{(?:OLD)?PWD\})/, '.')
  if (/\$/.test(full)) return null
  if (full.startsWith('/')) return [normal(full)!]
  if (folders.unknown) return null
  const found: string[] = []
  for (const folder of folders.paths) {
    const one = normal(`${folder}/${full}`)
    if (one === null) return null
    found.push(one)
  }
  return folders.unknown ? null : found
}

/** The folder of a command when the caller does not know it. */
export const SOMEWHERE = '/(unknown)'

/** A path without `.` and `..`. Null when it goes up from an unknown folder. */
function normal(path: string): string | null {
  const names: string[] = []
  for (const name of parts(path)) {
    if (name === '..') {
      if (names.length === 1 && names[0] === SOMEWHERE.slice(1)) return null
      names.pop()
    } else if (name !== '.') names.push(name)
  }
  return `/${names.join('/')}`
}
