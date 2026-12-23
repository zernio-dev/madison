// What a shell command of the agent must not do: read the value of a key. Zernio's docs and code name `ZERNIO_API_KEY`, and
// Madison searches and writes about both, so a command may name a key, an env file or `process.env` in a text. The agent's
// environment holds none of the service's keys (`childEnv` in guard.ts), and in a container its commands run as a user that
// cannot open their files. This check is one more layer on top, and a best effort: it reads the command, not what a script on
// disk does, and not a name that the command puts together when it runs.

import {
  type Folders,
  globMatches,
  holdsKeys,
  isClaudeLoginName,
  isHomeSecret,
  leadsToKeys,
  resolvePath,
  SOMEWHERE,
} from './shell-folders.ts'
import { type CodeText, type CodeUse, ProgramCode, stringsOf } from './shell-code.ts'
import { endTime, onTime, parseShell, type ShellCommand, ShellTextError, startTime, tick } from './shell-words.ts'

/**
 * Variables that hold a key of the service, and the credentials that the Claude CLI reads from its environment: `childEnv`
 * in guard.ts passes those to the agent, so this check is what hides their values. `ANTHROPIC_CUSTOM_HEADERS` can hold the
 * `Authorization` header of a gateway. The AWS and Azure names are the logins of Bedrock and Foundry. The OpenAI and Gemini
 * names are the keys of the other model providers (docs/user/model-providers.md); `OPENAI_BASE_URL`, the custom endpoint, can hold a
 * key in its address, so it is one too. `MADISON_SECRET_KEY_V<n>`, an older key of a rotation, opens stored keys too. Other URL and model names (`ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`) stay readable.
 */
const KEY = String.raw`(?:ZERNIO_\w*KEY|MCP_\w*(?:KEY|TOKEN|SECRET)|MADISON_\w*(?:KEY|TOKEN)|MADISON_SECRET_KEY_V\d+|ANTHROPIC_\w*(?:KEY|TOKEN)|ANTHROPIC_CUSTOM_HEADERS|CLAUDE_CODE_OAUTH_\w*TOKEN|CLAUDE_CODE_CLIENT_KEY_PASSPHRASE|AWS_BEARER_TOKEN_BEDROCK|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AZURE_CLIENT_SECRET|AZURE_CLIENT_CERTIFICATE_PASSWORD|AZURE_PASSWORD|OPENAI_API_KEY|OPENAI_BASE_URL|GEMINI_API_KEY|GOOGLE_API_KEY)`
const KEY_NAME = new RegExp(`^${KEY}$`)
const KEY_IN_TEXT = new RegExp(`\\b${KEY}\\b`)
/** The names of `KEY`, for `${!A*}`. `MADISON_` stands for every name that starts with it. */
const KEY_STARTS = [
  'ZERNIO_API_KEY',
  'ZERNIO_STAFF_API_KEY',
  'ZERNIO_RULES_API_KEY',
  'MCP_ZERNIO_API_KEY',
  'MADISON_',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AZURE_CLIENT_SECRET',
  'AZURE_CLIENT_CERTIFICATE_PASSWORD',
  'AZURE_PASSWORD',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
]

// ---- Files

const ENV_FILE = /^[\w.-]*\.env(?:[.~_-][\w.~-]*)?$|^\.envrc$/i
/** Files with names and no values, and the `x.env` of program code. */
const NO_SECRET =
  /(?:^|[._-])(?:example|schema|sample|template|dist)(?:\.|$)|\.(?:[cm]?[jt]sx?|mdx?|html|log)$|(?:^|\.)(?:process|meta|Bun|Deno)\.env\b/i
/** What a pattern such as `.env*` or `*.env` is tried on. */
const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.development', '.envrc']
const NAMED_ENV_FILES = ['web.env', 'server.env']
const HOME = String.raw`(?:~[\w-]*|\$HOME|\$\{HOME[^}]*\}|/home/[^/]+|/root)`
const IN_HOME = new RegExp(`^(?:file://)?${HOME}/+(?:\\./+)*(\\.[^/]*)`)
/** The login of Claude Code in its folder in a home: `~/.claude/.credentials.json`, `~/.claude/backups/x`. */
const IN_CLAUDE_FOLDER = new RegExp(`^(?:file://)?${HOME}/+(?:\\./+)*\\.claude/+(?:\\./+)*([^/]*)`)

/** The first `{a,b}` with no other brace in it: where it starts and ends. */
function braceOf(word: string): [number, number] | null {
  let open = -1
  let comma = false
  for (let at = word.indexOf('{'); at >= 0 && at < word.length; at++) {
    const c = word[at]
    if (c === '{') {
      open = word[at - 1] === '$' ? -1 : at
      comma = false
    } else if (c === ',') comma = true
    else if (c === '}') {
      if (open >= 0 && comma) return [open, at]
      open = -1
    }
  }
  return null
}

/**
 * The limits of one check. A command that goes over one is refused (the check fails closed), so that no command can hold up
 * the service: a command longer than `MAX_COMMAND` is not read at all, and a check stops after `MAX_STEPS` steps or
 * `MAX_TIME` milliseconds, whichever comes first.
 */
const MAX_COMMAND = 256_000
const MAX_STEPS = 400_000
const MAX_TIME = 1000
let steps = 0
function spend(count: number): void {
  steps += count
  if (steps > MAX_STEPS) throw new ShellTextError('too many steps')
  onTime()
}

/** The characters of one check, all together: a text that several programs get is read again for each. */
const MAX_CHARACTERS = 1_500_000
let characters = 0
function read(text: string): void {
  characters += text.length
  if (characters > MAX_CHARACTERS) throw new ShellTextError('too much text')
}

/** `{a,b}` written out, as the shell does: at most 64 words. */
function withoutBraces(word: string): string[] {
  let words = [word]
  for (let round = 0; round < 6; round++) {
    const next = words.flatMap((one) => {
      const [from, to] = braceOf(one) ?? []
      return from === undefined
        ? [one]
        : one
            .slice(from + 1, to)
            .split(',', 64)
            .map((choice) => one.slice(0, from) + choice + one.slice(to! + 1))
    })
    if (next.length === words.length) break
    words = next.slice(0, 64)
    spend(words.length * (1 + word.length / 100))
  }
  return words
}

function isEnvFile(name: string): boolean {
  if (NO_SECRET.test(name)) return false
  name = name.replace(/\[\[:\w{1,9}:\]\]/g, '?')
  if (ENV_FILE.test(name)) return true
  if (!/[*?[]/.test(name) || name.length > 60) return false
  // As in the shell, `*` alone does not mean a name with a dot in front.
  return (
    (/^\.|env/.test(name) && ENV_FILES.some((file) => globMatches(name, file))) ||
    (name.includes('env') && NAMED_ENV_FILES.some((file) => globMatches(name, file)))
  )
}

function isSecretFile(word: string): boolean {
  if (word.length > 4096) return false
  // `${FILE:-.env}`
  const byDefault = word.replace(/\$\{\w*:?[-=+]([^{}]*)\}/g, '$1')
  if (byDefault !== word && isSecretFile(byDefault)) return true
  // A sentence, or the program of another tool, that ends in a path is not a file.
  if (/[\s|()"\\]/.test(word) && !/^[/~$]|^\.{1,2}\/|^\.env/.test(word)) return false
  // `.env$x` and `$x.env`: what the variable holds is not known.
  return withoutBraces(word.replace(/(?<=[\w.])(?:\$\{[^{}]*\}|\$\w+|\$\(\))|(?:\$\{[^{}]*\}|\$\w+|\$\(\))(?=\.env)/g, '')).some((one) => {
    if (one.startsWith('$XDG_CONFIG_HOME') || one.startsWith('${XDG_CONFIG_HOME')) return true
    const folder = IN_HOME.exec(one)?.[1]
    const inClaude = IN_CLAUDE_FOLDER.exec(one)?.[1]
    if (
      inClaude !== undefined &&
      (inClaude === 'backups' || isClaudeLoginName(inClaude) || (/[*?[]/.test(inClaude) && globMatches(inClaude.slice(0, 60), 'backups')))
    )
      return true
    if (
      folder !== undefined &&
      (folder === '.config' || (/[*?[]/.test(folder) && globMatches(folder.slice(0, 60), '.config')) || isHomeSecret(folder))
    )
      return true
    const last = one.replace(/\/+$/, '').split('/').at(-1) ?? ''
    return isEnvFile(last) || isClaudeLoginName(last)
  })
}

/** `/proc`, also when the raw text hides it: `/"proc"/self`, `/p*\/self`. */
function isProc(word: string): boolean {
  const first = /^\/+(?:\.{1,2}\/+)*([^/\s]{1,20})(?:\/|$)/.exec(word)?.[1]
  return first !== undefined && (first === 'proc' || (/^[p?[].*[*?[\]]|^\?/.test(first) && globMatches(first, 'proc')))
}

// ---- Programs

/** Programs that run another command: `sudo cat x` is a `cat`. */
const WRAPPERS = new Set([
  'sudo',
  'doas',
  'command',
  'builtin',
  'exec',
  'env',
  'nohup',
  'nice',
  'ionice',
  'time',
  'timeout',
  'setsid',
  'stdbuf',
  'xargs',
  'parallel',
  'watch',
  'busybox',
  'npx',
  'bunx',
  'coproc',
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  '!',
  '{',
  'function',
])
/** Their options that take the next word as a value. */
const VALUE_OPTION: Record<string, RegExp> = {
  sudo: /^-[ugCUhpTRD]$|^--(?:user|group|host|prompt|chdir|chroot|role|type)$/,
  doas: /^-[uC]$/,
  env: /^-[uC]$|^--(?:unset|chdir)$/,
  timeout: /^-[sk]$|^--(?:signal|kill-after)$/,
  xargs: /^-[InPLdEsa]$|^--(?:max-args|max-procs|max-lines|max-chars|delimiter|arg-file)$/,
  nice: /^-n$|^--adjustment$/,
  ionice: /^-[cnp]$|^--class(?:data)?$/,
  parallel: /^-[jNnLIa]$|^--(?:jobs|max-args|arg-file)$/,
  stdbuf: /^-[ioe]$/,
  watch: /^-n$|^--interval$/,
  exec: /^-a$/,
  time: /^-[fo]$/,
  npx: /^-[pw]$|^--(?:package|workspace)$/,
  bunx: /^-p$/,
}
/** Programs that run a command of their own words somewhere inside them: `docker exec x printenv`. */
const RUNNERS = new Set([
  'docker',
  'podman',
  'docker-compose',
  'kubectl',
  'pnpm',
  'yarn',
  'npm',
  'uv',
  'uvx',
  'poetry',
  'pipx',
  'bun',
  'deno',
  'su',
  'ssh',
  'nsenter',
  'chroot',
  'unshare',
  'setpriv',
  'flock',
  'script',
  'strace',
  'ltrace',
  'tmux',
  'screen',
  'find',
  'fd',
  'direnv',
  'systemd-run',
  'runuser',
  'gosu',
  'su-exec',
  'taskset',
  'numactl',
  'dumb-init',
  'tini',
  'chronic',
  'unbuffer',
  'firejail',
  'toybox',
  'pipenv',
])
const ASSIGNMENT = /^(\w+)(?:\[[^\]]*\])?\+?=([^]*)$/
const baseName = (word = ''): string => word.split('/').at(-1) ?? ''

const OTHER_NAME: Record<string, string> = { fdfind: 'fd', gtar: 'tar', bsdtar: 'tar', gfind: 'find', ggrep: 'grep' }

type Simple = ShellCommand & { name: string; args: string[]; wrappers: string[] }

function simple(command: ShellCommand): Simple {
  const { words } = command
  const wrappers: string[] = []
  const reads = [...command.reads]
  let at = 0
  for (;;) {
    while (at < words.length && ASSIGNMENT.test(words[at]!)) at++
    const wrapper = baseName(words[at])
    // `command -v node` only says where the program is.
    if (!WRAPPERS.has(wrapper) || (wrapper === 'command' && /^-[vV]$/.test(words[at + 1] ?? ''))) break
    // `parallel` gives its input to a command, as `xargs` does.
    wrappers.push(wrapper === 'parallel' ? 'xargs' : wrapper)
    at += wrapper === 'function' ? 2 : 1
    while (at < words.length && /^-|^\.?\d[\w.]*$|^\{\}$/.test(words[at]!)) {
      const option = words[at]!
      const takesInput = wrappers.at(-1) === 'xargs'
      if (takesInput && (option === '-a' || option === '--arg-file')) reads.push(words[at + 1] ?? '')
      if (takesInput && /^--arg-file=|^-a./.test(option)) reads.push(option.replace(/^(?:--arg-file=|-a)/, ''))
      at += VALUE_OPTION[wrapper]?.test(option) ? 2 : 1
    }
  }
  const name = baseName(words[at])
  return { ...command, reads, name: OTHER_NAME[name] ?? name, args: words.slice(at + 1), wrappers }
}

/** They name files, and read none. */
const NAMES_ONLY = new Set([
  'echo',
  'printf',
  'ls',
  'test',
  '[',
  '[[',
  'touch',
  'mkdir',
  'rm',
  'rmdir',
  'stat',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'tee',
  'chmod',
  'chown',
  'for',
  'case',
  'select',
  'alias',
  'unset',
  'return',
  'exit',
  'which',
  'type',
  'read',
  'cd',
  'pushd',
  'du',
  'tree',
  'code',
])
const COUNTS = new Set(['wc', ...NAMES_ONLY])
const COPIES = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'scp'])
const BLOCK_END = /^(?:done|fi|esac|\})$/
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish'])
const PRINTS_VARIABLES = new Set(['export', 'declare', 'typeset', 'readonly'])
const TEST_RUNNERS = /^(?:vitest|jest|playwright|mocha|ava|npm|pnpm|yarn|bun)$/
/** The arguments without the names of tests: `--grep 'reads .env'`. */
const withoutTestNames = (name: string, args: string[]): string[] => {
  const option = TEST_RUNNERS.test(name) ? /^(?:-t|-g|--grep|--testNamePattern|--test-name-pattern)$/ : /^--test-name-pattern$/
  return args.filter((arg, i) => !option.test(args[i - 1] ?? '') && !/^--(?:grep|testNamePattern|test-name-pattern)=/.test(arg))
}

/**
 * Programs whose first word is a pattern or a program, and not a file. The letters take a value: the next word, or the rest
 * of their own. `pattern` letters give the pattern itself, `file` letters a file that is read.
 */
type PatternFirst = { values: string; pattern: string; file: string; long: RegExp }
const GREP: PatternFirst = {
  values: 'ABCmdD',
  pattern: 'e',
  file: 'f',
  long: /^--(?:exclude(?:-dir|-from)?|max-count|context|after-context|before-context|binary-files|label|directories|devices)$/,
}
const RG: PatternFirst = {
  values: 'ABCmtTjMErd',
  pattern: 'e',
  file: 'fg',
  long: /^--(?:type(?:-not|-add)?|max-count|context|after-context|before-context|replace|sort|sortr|max-depth|threads|encoding|ignore-file|colors?|engine|context-separator|field-match-separator|max-columns|max-filesize)$/,
}
const SED: PatternFirst = { values: 'l', pattern: 'e', file: 'f', long: /^--line-length$/ }
const AWK: PatternFirst = { values: 'Fv', pattern: 'e', file: 'f', long: /^--(?:field-separator|assign)$/ }
const JQ: PatternFirst = { values: '', pattern: '', file: 'f', long: /^--(?:indent|tab)$/ }
const PATTERN_FIRST: Record<string, PatternFirst> = {
  grep: GREP,
  rgrep: GREP,
  egrep: GREP,
  fgrep: GREP,
  zgrep: GREP,
  bzgrep: GREP,
  xzgrep: GREP,
  ugrep: GREP,
  rg: RG,
  ag: RG,
  ack: RG,
  sed: SED,
  gsed: SED,
  awk: AWK,
  gawk: AWK,
  mawk: AWK,
  jq: JQ,
  yq: JQ,
}
const PATTERN_LONG = /^--(?:regexp|expression)$/
const FILE_LONG = /^--(?:file|from-file|include|glob|iglob)$/

/** The programs and the files of a command such as `grep -e a -f b c`. */
function patternAndFiles(
  args: readonly string[],
  options: PatternFirst,
): { patterns: string[]; files: string[]; paths: string[]; named: string[] } {
  // `yq eval '.a' file`
  if (options === JQ && /^(?:e|ea|eval|eval-all)$/.test(args[0] ?? '')) args = args.slice(1)
  const patterns: string[] = []
  const files: string[] = []
  const rest: string[] = []
  let fromFile = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') {
      for (const one of args.slice(i + 1)) rest.push(one)
      break
    }
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=')
      const name = equals < 0 ? arg : arg.slice(0, equals)
      const value = (): string => (equals < 0 ? (args[++i] ?? '') : arg.slice(equals + 1))
      if (PATTERN_LONG.test(name)) patterns.push(value())
      else if (FILE_LONG.test(name)) {
        fromFile ||= /file$/.test(name)
        files.push(value())
      } else if (options === JQ && /^--arg(?:json)?$/.test(name)) i += 2
      else if (options === JQ && /^--(?:slurp|raw)file$/.test(name)) {
        files.push(args[i + 2] ?? '')
        i += 2
      } else if (options.long.test(name)) value()
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (let k = 1; k < arg.length && k < 40; k++) {
        const letter = arg[k]!
        const kind = options.pattern.includes(letter)
          ? patterns
          : options.file.includes(letter)
            ? files
            : options.values.includes(letter)
              ? null
              : undefined
        if (kind === undefined) continue
        const value = k + 1 < arg.length ? arg.slice(k + 1) : (args[++i] ?? '')
        kind?.push(value)
        fromFile ||= letter === 'f'
        break
      }
    } else rest.push(arg)
  }
  if (patterns.length === 0 && !fromFile && !args.includes('--files')) patterns.push(...rest.splice(0, 1))
  // `-g '!.env'` leaves the file out.
  // `named` are the files that options give, as `-f x`, without the words that are left.
  const named = files.filter((file) => !file.startsWith('!'))
  return { patterns, files: [...named, ...rest], paths: rest, named }
}

/** Options of git, before the command, that take the next word as a value. */
const GIT_VALUE_OPTION = /^(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env|super-prefix|exec-path|attr-source))$/
/** The command of `git -C x -c a=b <command>`. */
const gitCommandOf = (args: readonly string[]): string =>
  args.find((arg, i) => !arg.startsWith('-') && !GIT_VALUE_OPTION.test(args[i - 1] ?? '')) ?? ''

/**
 * The command of git is `credential`, or an alias or a setting of it holds that word: `git -c alias.c=credential c fill`,
 * `git config alias.c '!git credential fill'`, `GIT_CONFIG_VALUE_0=credential`. `--config-env` takes its value from a variable.
 */
function namesCredentials(words: readonly string[], args: readonly string[]): boolean {
  if (/^credential(?:$|-)/.test(gitCommandOf(args))) return true
  if (words.some((word) => /^GIT_CONFIG_(?:VALUE_\d+|PARAMETERS)=.*credential/i.test(word))) return true
  const sets = gitCommandOf(args) === 'config'
  return args.some((arg, i) => {
    const before = args[i - 1] ?? ''
    if (!sets && !/^(?:-c|--config-env)$/.test(before) && !/^--config-env=/.test(arg)) return false
    const alias = /^(?:--config-env=)?alias\.[\w.-]+(?:=([^]*))?$/i.exec(arg)
    if (!alias) return false
    return /^--config-env/.test(before + arg) || /credential/i.test(alias[1] ?? args[i + 1] ?? '')
  })
}

/** The files that `git grep -f` and `-nf<file>` read for their patterns. */
function grepPatternFiles(rest: readonly string[]): string[] {
  return patternAndFiles(rest, GREP).named
}

/**
 * The folders that paths of `git -C a -C b --work-tree c <command>` can be relative to: the `-C` words before the command, joined as
 * `cd a; cd b` does, and the work tree. Git takes the work tree whatever the order of the two, so both are tried.
 */
function gitFoldersOf(args: readonly string[]): string[] {
  const before = args.slice(
    0,
    Math.max(
      0,
      args.findIndex((arg, i) => !arg.startsWith('-') && !GIT_VALUE_OPTION.test(args[i - 1] ?? '')),
    ),
  )
  const join = (words: string[]): string =>
    words.reduce((folder, next) => (folder === '' || /^[/~$]/.test(next) ? next : `${folder}/${next}`), '')
  const changed = join(before.filter((_, i) => before[i - 1] === '-C'))
  const treeWords = before.flatMap((arg, i) => (before[i - 1] === '--work-tree' ? [arg] : (/^--work-tree=(.+)$/.exec(arg)?.slice(1) ?? [])))
  // A relative work tree is relative to the folder of `-C` that came before it: the words in their order are a base as well.
  const inOrder = join(
    before.flatMap((arg, i) =>
      before[i - 1] === '-C' || before[i - 1] === '--work-tree' ? [arg] : (/^--work-tree=(.+)$/.exec(arg)?.slice(1) ?? []),
    ),
  )
  // Git can also resolve a relative work tree after all the `-C`.
  const changedWords = before.filter((_, i) => before[i - 1] === '-C')
  return [...new Set([inOrder, changed, join(treeWords), join([...changedWords, ...treeWords])])].filter((folder) => folder !== '')
}

/** The files of options such as `--contents=<file>` and `-c blame.ignoreRevsFile=<file>`, in both spellings. */
function gitFileOptions(args: readonly string[]): string[] {
  const names = /^--(?:contents|ignore-revs-file|pathspec-from-file)$/
  return args.flatMap((arg, i) => {
    const attached = /^(?:--(?:contents|ignore-revs-file|pathspec-from-file)=|blame\.ignorerevsfile=)(.+)$/i.exec(arg)?.[1]
    return attached !== undefined ? [attached] : names.test(args[i - 1] ?? '') ? [arg] : []
  })
}

/** The files that git reads for another reason than that they are in the repository. */
function gitFiles(args: readonly string[]): string[] {
  const at = args.findIndex((arg, i) => !arg.startsWith('-') && !GIT_VALUE_OPTION.test(args[i - 1] ?? ''))
  const rest = args.slice(at + 1)
  const valuesOf = (option: RegExp): string[] =>
    rest.flatMap((arg, i) =>
      option.test(rest[i - 1] ?? '')
        ? [arg]
        : option.test(arg.slice(0, 2)) && !arg.startsWith('--')
          ? [arg.slice(2)]
          : arg.startsWith('--file=')
            ? [arg.slice(7)]
            : [],
    )
  switch (args[at]) {
    case 'commit':
    case 'tag':
    case 'merge':
    case 'notes':
      return valuesOf(/^(?:-F|--file)$/)
    case 'config':
      return valuesOf(/^(?:-f|--file)$/)
    case 'hash-object':
      return rest
    case 'show':
    case 'cat-file': {
      const end = rest.includes('--') ? rest.indexOf('--') : rest.length
      return rest.flatMap((arg, i) =>
        arg.startsWith('-') ? [] : arg.includes(':') ? [arg.slice(arg.indexOf(':') + 1)] : i > end ? [arg] : [],
      )
    }
    case 'diff':
    case 'log':
    case 'blame':
    case 'annotate':
    case 'stash':
      if (args[at] === 'log' && !rest.some((arg) => /^-[a-z]*p$|^--patch$|^-L/.test(arg))) return []
      return rest.filter((arg, i) => !arg.startsWith('-') && !/^(?:-[SGLn]|--(?:grep|author|since|until|format))$/.test(rest[i - 1] ?? ''))
    case 'grep':
      return rest.some((arg) => /^--(?:no-index|no-exclude-standard)$/.test(arg))
        ? patternAndFiles(rest, GREP).files
        : grepPatternFiles(rest)
    default:
      return []
  }
}

/** `find -exec cat {} +`, and not `find -exec ls {} +`. */
const runsReader = (args: readonly string[]): boolean =>
  args.some((arg, i) => /^-(?:exec|execdir|ok|okdir|x|X|-exec|-exec-batch)$/.test(arg) && !COUNTS.has(baseName(args[i + 1])))

/** The words of `gh` that name a file: a text, a title or a filter of it only looks like one. */
function ghFiles(args: readonly string[]): string[] {
  if (/^(?:gist|release|secret|variable)$/.test(args[0] ?? '')) return [...args]
  return args.flatMap((arg, i) => {
    const option = /^(?:--body-file|--input|-F|--env-file|--template)$/.test(args[i - 1] ?? '')
    const inWord = /^(?:--body-file|--input)=(.*)$/.exec(arg)?.[1]
    const at = arg.indexOf('=@')
    return [...(option ? [arg] : []), ...(inWord ? [inWord] : []), ...(at >= 0 ? [arg.slice(at + 2)] : [])]
  })
}

/** The files that a command may read, from its words. */
function filesOf({ name, args, reads }: Simple): string[] {
  if (NAMES_ONLY.has(name)) return reads
  // `git blame --contents=<file>` prints the lines of that file, and git names the first bad line of the others in its error.
  if (name === 'git') return [...reads, ...gitFiles(args), ...gitFileOptions(args)]
  if (name === 'gh') return [...reads, ...ghFiles(args)]
  // The pattern of `fd '^\.env'`.
  if (name === 'find' || name === 'fd') {
    if (!runsReader(args)) return reads
    spend(args.length)
    const { own, runs } = runsOf(args)
    return [
      ...reads,
      ...found(own),
      ...(name === 'fd' ? notOptions(own).map((arg) => arg.replace(/^\^|\$$|\\(?=\.)/g, '')) : []),
      ...runs.flatMap((words) => filesOf(simple({ words, reads: [], input: '', nested: false, pipeline: 0 }))),
    ]
  }
  let files: readonly string[] = args
  const options = PATTERN_FIRST[name]
  if (options === RG && args.includes('--files')) return reads
  if (options) {
    const { patterns, files: named } = patternAndFiles(args, options)
    files = named
    // `sed 'r .env'` and `awk '{ getline < ".env" }'`
    if (options === SED)
      files = [...files, ...patterns.flatMap((text) => [...text.matchAll(/\b[rRwW][ \t]+([^\s;}]+)/g)].map((match) => match[1]!))]
    if (options === AWK)
      files = [...files, ...patterns.filter((text) => /getline|ARGV/.test(text)).flatMap((text) => stringsOf(text).strings)]
  } else if (COPIES.has(name)) files = copied(args)
  const values = files.flatMap((arg, i) => {
    const before = files[i - 1] ?? ''
    if (/^(?:--(?:exclude|ignore)|!)/.test(arg) || /^--(?:exclude|ignore)[\w-]*$/.test(before)) return []
    if (/^https?:/.test(arg) || (name === 'zip' && before === '-x')) return []
    // `--env-file=.env`, `if=.env`, `file=@.env`, `file=<.env`
    return /[=@]/.test(arg) ? [arg, ...arg.split(/[=@<]+/)] : [arg]
  })
  return [...reads, ...values]
}

/** The words of `find` itself, and each command that it runs: `find docs -exec grep x {} +`. */
function runsOf(args: readonly string[]): { own: string[]; runs: string[][] } {
  const own: string[] = []
  const runs: string[][] = []
  let run: string[] | null = null
  for (const arg of args) {
    if (run && (arg === ';' || arg === '+')) run = null
    else if (run) run.push(arg)
    else if (/^-(?:exec|execdir|ok|okdir|x|X|-exec|-exec-batch)$/.test(arg)) runs.push((run = []))
    else own.push(arg)
  }
  return { own, runs }
}

/** The names that `find` looks for, without the ones that it leaves out. */
const found = (args: readonly string[]): string[] =>
  args.filter((_, i) => !(/^-(?:i?name|i?path|i?wholename)$/.test(args[i - 1] ?? '') && /^(?:!|-not)$/.test(args[i - 2] ?? '')))

// ---- Folders

/** The last word is where the copy goes. */
const copied = (args: readonly string[]): readonly string[] =>
  args.some((arg) => /^(?:-t|--target-directory)/.test(arg)) ? args : args.slice(0, -1)
const notOptions = (args: readonly string[]): string[] => args.filter((arg) => !arg.startsWith('-'))

/** The folders that a command reads with all that is in them, or null when it reads none. `.` is the folder that it runs in. */
function foldersRead({ name, args }: Pick<Simple, 'name' | 'args'>): string[] | null {
  const options = PATTERN_FIRST[name]
  if (options === GREP || options === RG) {
    if (
      options === GREP &&
      name !== 'rgrep' &&
      name !== 'ugrep' &&
      !args.some(
        (arg, i) =>
          /^-[A-Za-z]*[rR]/.test(arg) ||
          /^--(?:dereference-)?recursive$|^--directories=recurse$|^-d=?recurse$/.test(arg) ||
          (arg === 'recurse' && /^(?:-d|--directories)$/.test(args[i - 1] ?? '')),
      )
    )
      return null
    if (args.includes('--files')) return null
    const { paths } = patternAndFiles(args, options)
    return paths.length > 0 ? paths : ['.']
  }
  if (name === 'git') {
    if (gitCommandOf(args) !== 'grep') return null
    // Outside a repository `git grep` searches the plain folder, as with `--no-index`. Its words are no paths: one is a pattern.
    // A path is relative to the folder of `-C`, and several `-C` follow each other.
    const bases = gitFoldersOf(args)
    const after = args.slice(args.findIndex((arg, i) => !arg.startsWith('-') && !GIT_VALUE_OPTION.test(args[i - 1] ?? '')) + 1)
    const paths = patternAndFiles(after, GREP).paths
    return [
      ...(bases.length === 0 ? ['.'] : bases),
      ...bases.flatMap((base) => paths.map((path) => (/^[/~$]/.test(path) ? path : `${base}/${path}`))),
      ...(bases.length === 0 ? paths : []),
    ]
  }
  if (name === 'find' || name === 'fd') return runsReader(args) ? foldersListed(name, args) : null
  if (name === 'tar') {
    if (!args.some((arg, i) => /^-[A-Za-z]*c/.test(arg) || arg === '--create' || (i === 0 && /^[A-Za-z]*c/.test(arg)))) return null
    // The first word holds letters, and the name of the archive is no folder.
    return args.filter(
      (arg, i) =>
        !arg.startsWith('-') &&
        !(i === 0 && /^[A-Za-z]+$/.test(arg)) &&
        !(/^-[A-Za-z]*f$|^--file$/.test(args[i - 1] ?? '') || (i === 1 && /^[A-Za-z]*f$/.test(args[0]!))),
    )
  }
  // A link to a folder opens all of it.
  if (name === 'rsync' || name === 'ln') return notOptions(copied(args))
  if (name === 'cp' || name === 'scp')
    return args.some((arg) => /^-\w*[rRa]|^--(?:recursive|archive)$/.test(arg)) ? notOptions(copied(args)) : null
  // The first word is the archive.
  if (name === 'zip' || name === '7z') return notOptions(args).slice(name === 'zip' ? 1 : 2)
  if (name === 'diff' && args.some((arg) => /^-\w*r|^--recursive$/.test(arg))) return notOptions(args)
  return null
}

/** The folders whose files a command names. */
function foldersListed(name: string, args: readonly string[]): string[] {
  if (name === 'find') {
    const end = args.findIndex((arg, i) => /^(?:-(?![HLPOD])|[(!])/.test(arg) && args[i - 1] !== '-D')
    const starts = notOptions(args.slice(0, end < 0 ? undefined : end))
    return starts.length > 0 ? starts : ['.']
  }
  if (name === 'fd') return ['.', ...notOptions(args)]
  if (name === 'rg' && args.includes('--files')) {
    const { paths } = patternAndFiles(args, RG)
    return paths.length > 0 ? paths : ['.']
  }
  if (name === 'tree' || (name === 'ls' && args.some((arg) => /^-\w*R|^--recursive$/.test(arg))))
    return notOptions(args).length > 0 ? notOptions(args) : ['.']
  return []
}

// ---- Program code

const NODE = /^(?:node|nodejs|bun|deno|tsx|ts-node)$/
const PYTHON = /^(?:python[\d.]*|uv|ipython)$/
/** How the code of each language reads its environment. Texts in quotes are left out for node and python. */
const READS_ENV: [RegExp, RegExp][] = [
  [
    NODE,
    /\b(?:process|Bun|Deno|import\.meta)\s*(?:\?\.|\.)\s*env\b|\bprocess\s*(?:\?\.\s*)?\[|=\s*process\b(?!\s*[.?\w])|(?:^|[(,])\s*process\s*(?:[),;]|$)|\bprocess\.report\b|\{[^{}]{0,200}\benv\b[^{}]{0,200}\}\s*=\s*(?:process|Bun|Deno)\b|\bloadEnvFile\b/,
  ],
  [PYTHON, /\benvironb?\b|\bgetenvb?\b|\bload_dotenv\b|\bdotenv_values\b/],
  [/^ruby$/, /\bENV\b/],
  [/^perl$/, /[%$]\{?(?:::)?ENV\b/],
  [/^php$/, /getenv|\$_ENV|\$_SERVER|phpinfo/],
  [/^[gm]?awk$/, /\bENVIRON\s*\[|\bin\s+ENVIRON\b/],
  [/^[jy]q$/, /(?:^|[|(\[;:=+]|\b(?:then|else|and|or)\b)\s*env\b(?!\s*:)|^[^{]*,\s*env\b|\$ENV\b|\bstrenv\b|\benvsubst\b/],
]
const JQ_ENV = READS_ENV.at(-1)![1]
/** A jq program without its texts. One with `\\(…)` in it is code too. */
function jqCode(program: string): string {
  let out = ''
  for (let at = 0; at < program.length;) {
    if (program[at] !== '"') {
      out += program[at++]
      continue
    }
    let end = at + 1
    while (end < program.length && program[end] !== '"') end += program[end] === '\\' ? 2 : 1
    const text = program.slice(at, end + 1)
    out += end < program.length && !text.includes('\\(') ? '""' : text
    at = end + 1
  }
  return out
}
/** Calls that read the file they get, that run the command they get, and that go through the folder they get. */
const READ_CALLS =
  /(?:^|\.)(?:open|file|File|input|read(?!dir)\w*|Path|PurePath|create\w*Stream|copy\w*|cp\w*|rename\w*|move|load\w*|config|require|import|parse\w*|symlink\w*|link\w*|\w*[gG]et_?[cC]ontents|unlink|i?glob(?:Sync)?|get_key|RepositoryEnv|getlines?)$/
const RUN_CALLS =
  /(?:^|\.)(?:system|popen|Popen|run|call|check_output|check_call|getoutput|getstatusoutput|spawn\w*|exec(?:Sync|File|FileSync|[lv]\w*)|execa\w*|create_subprocess_\w+)$|^exec$|^(?:cp|child_process|childProcess)\.exec$/
/** The same calls, for a file that goes to a command as one of its words. */
const RUNS_WITH = new RegExp(RUN_CALLS.source)
const WALKS =
  /(?:^|\.)(?:f?walk|rglob|i?glob(?:Sync)?|scandir|iterdir|readdir\w*|listdir|opendir\w*|copytree|copy_tree|cpSync|make_archive)$/
/** `Path('/').rglob('*')`, and `os.chdir('/')` before `os.walk('.')`. */
const WALKS_FROM = new RegExp(`${WALKS.source}|(?:^|\\.)(?:Path|PurePath|chdir)$`)
const CHANGES_FOLDER = /(?:^|\.)chdir$/
/** Calls that only take a whole command line. */
const LINE_CALLS =
  /(?:^|\.)(?:system|popen|getoutput|getstatusoutput|execSync|create_subprocess_shell)$|^exec$|^(?:cp|child_process|childProcess)\.exec$/
/** More than this in one program is not followed, text by text. */
const MAX_TEXTS = 200

/** A word as the shell takes it literally. */
const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** Not the `body` of `run(['gh', 'pr', 'create', '--body', body])`, but the `c` of `run(['bash', '-c', c])`. */
const isNoArgument = ({ brackets, index, isInput }: CodeText | CodeUse): boolean => {
  const [inner] = brackets
  if (inner?.startsShell) return true
  // `run(['gh', …], input=body)`
  return !isInput && (inner?.sign !== '[' || index === 0)
}

/** The commands that program code runs: `run('cat x')`, `run(['cat', 'x'])`. */
function commandsOf(code: ProgramCode, goesHome: boolean): string[] {
  const lists = new Map<unknown, { words: string[]; inList: boolean }>()
  const commands: string[] = []
  for (const one of code.texts) {
    if (one.text.trim() === '' || one.isFolder || (one.isInput && !isNoArgument(one)) || !code.reaches(one, RUN_CALLS, isNoArgument))
      continue
    // `for c in ['ls', 'cat x']: os.system(c)`
    if (one.isInput) {
      commands.push(one.text)
      continue
    }
    const many = code.callOfMany(one)
    if (!many && one.text.includes(' ') && code.reaches(one, LINE_CALLS, isNoArgument)) {
      commands.push(one.text)
      continue
    }
    const call = one.brackets.find(({ name }) => RUN_CALLS.test(name)) ?? many ?? one.brackets.findLast(({ sign }) => sign === '[')
    if (!call) {
      commands.push(one.text)
      continue
    }
    const list = lists.get(call) ?? { words: [], inList: false }
    list.words.push(one.text)
    // `create_subprocess_exec('cat', 'x')` and `os.execlp('cat', 'cat', 'x')` take the words one by one.
    list.inList ||=
      call === many ||
      /(?:^|\.)(?:create_subprocess_exec|exec[lv]p?e?|spawn[lv]p?e?)$/.test((call as { name?: string }).name ?? '') ||
      one.brackets.some(({ sign }) => sign === '[')
    lists.set(call, list)
  }
  for (const { words, inList } of lists.values()) {
    // The first word of one command has no space in it: this is a list of commands.
    if (inList && !words[0]!.includes(' ')) commands.push([...words, ...(goesHome ? ['~'] : [])].map(quoted).join(' '))
    else for (const word of words) commands.push(word)
  }
  return commands
}

/** Why program code may not run: it reads the environment, an env file or a folder with keys, itself or through a command in it. */
function codeReads(name: string, readsEnv: RegExp, text: string, place: Place): string | null {
  read(text)
  if (!NODE.test(name) && !PYTHON.test(name)) {
    if (readsEnv.test(text) || /\bprintenv\b/.test(text)) return CODE
    const { strings } = stringsOf(text)
    if (strings.length > 2000) return CODE
    if (!PATTERN_FIRST[name] && strings.some(isSecretFile)) return CODE
    return /\bsystem\b|\bexec\b|\bpopen\b|\bgetline\b|`/.test(text)
      ? (strings.map((one) => check(one, place.deeper())).find((problem) => problem !== null) ?? null)
      : null
  }
  const code = new ProgramCode(text, PYTHON.test(name) ? 'python' : 'node', spend)
  if (readsEnv.test(code.bare)) return CODE
  if (/\bexpandvars\b/.test(code.bare) && code.texts.some((one) => KEY_IN_TEXT.test(one.text))) return VALUE
  const homes = [...code.homes, ...code.texts.filter((one) => !one.isAdded && /^(?:\/|~|\.\.)/.test(one.text) && place.above(one.text))]
  if (code.has(WALKS) && homes.some((one) => code.reaches(one, WALKS_FROM))) return SEARCH
  const inside = place.deeper()
  for (const one of [...code.homes, ...code.texts]) if (one.isFolder || code.reaches(one, CHANGES_FOLDER)) inside.enter(one.text)
  const commands = commandsOf(
    code,
    homes.some((one) => code.reaches(one, RUNS_WITH)),
  )
  if (commands.length > MAX_TEXTS) return CODE
  for (const command of commands) {
    const problem = check(command, inside.deeper())
    if (problem) return problem
  }
  // `for n in os.listdir('.')`, `if n.startswith('.env')`, and a key in a text: it looks for the key in the files that it finds.
  if (
    code.has(WALKS) &&
    code.has(READ_CALLS) &&
    KEY_IN_TEXT.test(text) &&
    (code.texts.some((one) => one.isTested && isSecretFile(one.text.replace(/^\^|\$$|\\(?=\.)/g, ''))) ||
      /\/[^/\n]{0,20}\\\.env[^/\n]{0,20}\/[a-z]{0,5}\.test\(|\.match\(\s*\/[^/\n]{0,20}\\\.env/.test(code.bare))
  )
    return CODE
  let files = 0
  for (const one of code.texts) {
    if (
      NODE.test(name) &&
      (/^dotenv(?:\/config)?$/.test(one.text) || (/^(?:node:)?process$/.test(one.text) && /\benv\b|\brequire\b/.test(code.bare)))
    )
      return CODE
    if (PYTHON.test(name) && /^(?:environb?|getenv)$/.test(one.text)) return CODE
    // `home + '/.config/x'`, `Path.home() / 'secrets'`
    const isPath = !/\s/.test(one.text)
    if (
      !isSecretFile(one.text) &&
      !(
        isPath &&
        (/(?:^|[/}])\.(?:config|ssh)(?:\/|$)|(?:^|[/}])\.claude\/(?:\.credentials\.json|backups)\b|(?:^|[/}])\.credentials\.json$/.test(
          one.text,
        ) ||
          /(?:^|[/}])\.(?:claude\.json|git-credentials)(?:[.~_-][^/]*)?$/.test(one.text) ||
          (homes.length > 0 && /(?:^|[/}])secrets(?:\/|$)/.test(one.text)) ||
          (/^[/~]/.test(one.text) && resolvePath(one.text, inside.folders)?.some((path) => holdsKeys(path, false))))
      )
    )
      continue
    if (++files > MAX_TEXTS || code.reaches(one, READ_CALLS)) return CODE
    // `for f in ['.env']: subprocess.run(['cat', f])`. The words in the call itself were checked as a command.
    if (!one.isInput && !one.brackets.some(({ name }) => RUN_CALLS.test(name)) && !code.callOfMany(one) && code.reaches(one, RUNS_WITH))
      return CODE
  }
  return null
}

// ---- Commands

/** Where a text runs: how deep it is inside other commands, and in which folders. */
class Place {
  readonly depth: number
  readonly folders: Folders

  constructor(depth: number, folders: Folders) {
    this.depth = depth
    this.folders = folders
  }

  deeper(): Place {
    return new Place(this.depth + 1, { paths: [...this.folders.paths], unknown: this.folders.unknown })
  }

  /** From here on a command can run there too. */
  enter(path: string): void {
    spend(folderWork(this.folders) * (1 + path.length / 100))
    const paths = path.length > MAX_FOLDER ? null : resolvePath(path, this.folders)
    if (paths === null || paths.some((one) => one.length > MAX_FOLDER) || this.folders.paths.length > MAX_VALUES)
      this.folders.unknown = true
    else for (const one of paths) if (!this.folders.paths.includes(one)) this.folders.paths.push(one)
  }

  /** A search through this folder finds keys, or nobody can tell where the folder is. */
  above(path: string): boolean {
    spend(folderWork(this.folders) * (1 + path.length / 100))
    const paths = resolvePath(path, this.folders)
    return paths === null || paths.some((one) => holdsKeys(one, true))
  }
}

/** More folders or values than this are not followed. */
const MAX_VALUES = 32
/** A longer folder is not followed. */
const MAX_FOLDER = 1024
/** The work of one path for each folder where it can be. */
const folderWork = (folders: Folders): number => folders.paths.reduce((sum, one) => sum + 1 + one.length / 100, 0)
/** A longer value is not followed: no path is. */
const MAX_LENGTH = 4096

/** What the commands of one text say together. */
class Context {
  readonly place: Place
  /** `d=src; grep -r x $d`: what a variable can hold. Null: the text does not tell. */
  private values = new Map<string, string[] | null>()
  /** Where the last `cd` went: the next one starts there. */
  private current: string[]
  private moved = false
  /** `f=.env; cat $f`: variables that hold the name of a file that must not be read. */
  readonly tainted = new Set<string>()
  private all: readonly Simple[]
  private pipelines = new Map<number, Simple[]>()
  private used = new Set<string>()

  constructor(all: readonly Simple[], place: Place) {
    this.all = all
    this.place = place
    this.current = [...place.folders.paths]
    for (const one of all) {
      const commands = this.pipelines.get(one.pipeline)
      if (commands) commands.push(one)
      else this.pipelines.set(one.pipeline, [one])
    }
    for (const one of all) {
      const declared = one.args.length > 0 && /^(?:export|declare|local|readonly|typeset)$/.test(one.name) ? one.args : []
      for (const word of [...one.words.slice(0, one.words.length - one.args.length), ...declared]) {
        const [, name, value] = ASSIGNMENT.exec(word) ?? []
        if (!name) continue
        if (this.takes(value!, one.pipeline)) this.tainted.add(name)
        this.holds(name, [value!], one.pipeline)
      }
      if (one.name === 'for') this.holds(one.args[0] ?? '', one.args.slice(2), one.pipeline)
      if (one.name === 'cd' || one.name === 'pushd')
        this.enter(notOptions(one.args)[0] ?? (one.args.includes('-') ? '$OLDPWD' : '~'), one.pipeline)
      if (one.name === 'for' && one.args.slice(2).some((arg) => this.takes(arg, one.pipeline))) this.tainted.add(one.args[0]!)
      if (one.name === 'read') {
        // `find apps -type d | while read d`
        const listed = this.listed(one.pipeline, false)
        for (const arg of notOptions(one.args)) this.values.set(arg, listed && listed.length <= MAX_VALUES ? listed : null)
        if (this.namesSecret(one.pipeline)) for (const arg of one.args) this.tainted.add(arg)
      }
    }
  }

  private holds(name: string, words: readonly string[], pipeline: number): void {
    const before = this.values.get(name)
    const now = words.length > MAX_VALUES ? null : words.map((word) => this.known(word, pipeline))
    const all =
      before === null || now === null || now.includes(null) ? null : [...new Set([...(before ?? []), ...now.flatMap((one) => one!)])]
    this.values.set(name, all && all.length <= MAX_VALUES && all.every((one) => one.length <= MAX_LENGTH) ? all : null)
  }

  /** As `filled`. A word that starts with a name, `docs/$i`, stays inside it: what the text does not tell there can be any name. */
  private known(word: string, pipeline: number): string[] | null {
    return this.filled(word, pipeline) ?? (/^[$]/.test(word) ? null : this.filled(word, pipeline, '*'))
  }

  /** A word with its variables filled in, for each value that they can have. `other` is for a variable that the text does not tell. */
  private filled(word: string, pipeline: number, other: string | null = null): string[] | null {
    let words = withoutBraces(word)
    if (word.includes('$()')) {
      const printed = this.listed(pipeline, true) ?? (other === null ? null : [other])
      if (!printed) return null
      words = words.flatMap((one) => printed.map((value) => one.replaceAll('$()', value)))
      if (words.length > MAX_VALUES) return null
    }
    for (let round = 0; round < 4; round++) {
      const next: string[] = []
      spend(words.reduce((sum, one) => sum + 1 + one.length / 100, 0))
      for (const one of words) {
        // `${a}`, `$a`, and `${a:-b}` with its default.
        const variable = /\$(?:\{(\w+)(?::?-([^{}$]{0,200}))?\}|(\w+))/g
        let match: RegExpExecArray | null
        while ((match = variable.exec(one)) && /^(?:HOME|PWD|OLDPWD)$/.test(match[1] ?? match[3]!)) {
          /* the next one */
        }
        if (!match) next.push(one)
        else {
          const held = this.values.get(match[1] ?? match[3]!)
          const values = match[2] === undefined ? (held ?? (other === null ? null : [other])) : [...(held ?? []), match[2]]
          if (!values) return null
          for (const value of values) {
            if (one.length + value.length > MAX_LENGTH + match[0].length) return null
            next.push(one.slice(0, match.index) + value + one.slice(match.index + match[0].length))
          }
        }
        if (next.length > MAX_VALUES) return null
      }
      if (next.length === words.length && next.every((one, i) => one === words[i])) return words
      words = next
    }
    return null
  }

  private lists = new Map<string, string[] | null>()
  /** What the commands of a pipeline print when they list files: `$(ls apps)`, `find apps |`. Null when one does something else. */
  private listed(pipeline: number, nested: boolean): string[] | null {
    const key = `${pipeline} ${nested}`
    const known = this.lists.get(key)
    if (known !== undefined) return known
    // A name that its own list holds: `for a in $(ls $a)`.
    this.lists.set(key, null)
    const commands = (this.pipelines.get(pipeline) ?? []).filter(
      (one) => one.nested === nested && one.name !== '' && !/^(?:while|read|done|for|do)$/.test(one.name),
    )
    let answer: string[] | null = []
    for (const one of commands) {
      if (/^(?:pwd|mktemp)$/.test(one.name) || (one.name === 'git' && /^(?:rev-parse|ls-files|diff|status)$/.test(one.args[0] ?? '')))
        answer.push('.')
      else if (one.name === 'ls')
        answer.push('*', ...(one.args.some((arg) => /^-\w*[aA]/.test(arg)) ? ['.*'] : []), ...notOptions(one.args))
      else if (one.name === 'find' || one.name === 'fd' || (one.name === 'rg' && one.args.includes('--files')))
        answer.push(...foldersListed(one.name, one.args).flatMap((folder) => [folder, `${folder}/*`]))
      else if (!/^(?:sort|uniq|head|tail|grep|egrep|shuf|tac|basename)$/.test(one.name)) {
        // It changes the names, or prints something else.
        answer = null
        break
      }
    }
    if (answer?.length === 0 || (answer && answer.length > MAX_VALUES)) answer = null
    // A variable in them is filled in by the caller, where it can be.
    this.lists.set(key, answer)
    return answer
  }

  /** `cd`: from here on a command can run there too. */
  private enter(word: string, pipeline: number): void {
    const { folders } = this.place
    // `cd -` as the first one goes to a folder that nobody knows.
    const back = word === '$OLDPWD' && this.moved
    this.moved = true
    const from = { paths: back ? [...folders.paths] : this.current, unknown: folders.unknown }
    this.current = []
    for (const one of back ? ['.'] : ((word === '$OLDPWD' ? null : this.known(word, pipeline)) ?? ['$'])) {
      const paths = one.length > MAX_FOLDER ? null : (resolvePath(one, from)?.filter((path) => path.length <= MAX_FOLDER) ?? null)
      spend(folderWork(from) * (1 + one.length / 100))
      for (const path of paths ?? []) if (!this.current.includes(path)) this.current.push(path)
      // `cd {a,b}` again and again: more places than this are not followed.
      if (this.current.length > MAX_VALUES) {
        this.current.length = MAX_VALUES
        folders.unknown = true
      }
      for (const path of paths ?? []) if (!folders.paths.includes(path)) folders.paths.push(path)
      if (paths === null || folders.paths.length > MAX_VALUES) folders.unknown = true
      if (folders.paths.length > MAX_VALUES) folders.paths.length = MAX_VALUES
    }
  }

  /** A search through one of these folders finds keys, or the text does not tell where they are. */
  above(words: readonly string[], pipeline: number): boolean {
    return words.length > 1000 || words.some((word) => this.known(word, pipeline)?.some((one) => this.place.above(one)) ?? true)
  }

  /** The path, from the folder of the command, is in a place with keys: `cd ~/.config; cat x`. */
  inside(word: string, pipeline: number): boolean {
    if (word.length >= 4096) return false
    // `cat ~/$f/*`: a value that the text does not tell can be any name.
    const words = this.filled(word, pipeline, '*') ?? []
    spend(words.reduce((sum, one) => sum + 1 + one.length / 100, 0) * folderWork(this.place.folders))
    return words.some((one) => leadsToKeys(one) || resolvePath(one, this.place.folders)?.some((path) => holdsKeys(path, false)))
  }

  private prints = new Map<number, { folder: boolean; file: boolean }>()
  /** What the pipeline prints for `xargs`: a folder that has keys in it, or a file that holds one. Worked out once for each pipeline. */
  printed(pipeline: number): { folder: boolean; file: boolean } {
    let answer = this.prints.get(pipeline)
    if (!answer) {
      const words = this.wordsPrinted(pipeline)
      answer = { folder: this.above(words, pipeline), file: words.some((word) => this.isSecret(word) || this.inside(word, pipeline)) }
      this.prints.set(pipeline, answer)
    }
    return answer
  }

  private wordsPrinted(pipeline: number): string[] {
    const commands = this.pipelines.get(pipeline) ?? []
    // `done | xargs cat`: the loop before it prints.
    const sources = commands.some((one) => BLOCK_END.test(one.name)) ? this.all : commands
    spend(sources.length)
    return sources.flatMap((one) =>
      /^(?:echo|printf|ls)$/.test(one.name) ? notOptions(one.args) : one.name === 'cat' ? one.input.split(/\s+/).filter(Boolean) : [],
    )
  }

  /** The word is the name of such a file, or `$(…)` puts one there. */
  takes(word: string, pipeline: number): boolean {
    return this.isSecret(word) || (word.includes('$()') && this.namesSecret(pipeline) && !this.onlyCounts(pipeline))
  }

  isSecret(word: string): boolean {
    if (isSecretFile(word)) return true
    return this.tainted.size > 0 && [...word.matchAll(/\$\{?(\w+)/g)].some((match) => this.tainted.has(match[1]!))
  }

  private named = new Map<number, boolean>()
  /** `ls .env* |`: a command of the pipeline prints the name of such a file. */
  namesSecret(pipeline: number): boolean {
    let answer = this.named.get(pipeline)
    if (answer === undefined) {
      const commands = this.pipelines.get(pipeline) ?? []
      // `ls -a | grep .env |`
      const lists = commands.filter(
        (one) =>
          /^(?:ls|find|fd)$/.test(one.name) ||
          (one.name === 'rg' && one.args.includes('--files')) ||
          (one.name === 'git' && one.args[0] === 'ls-files' && one.args.some((arg) => /^-\w*o|^--others$/.test(arg))),
      )
      const hidden = lists.some((one) => one.name !== 'ls' || one.args.some((arg) => /^-\w*[aA]/.test(arg)))
      const picks =
        lists.length > 0 &&
        commands.some(
          (one) =>
            PATTERN_FIRST[one.name] === GREP &&
            !one.wrappers.includes('xargs') &&
            !one.args.some((arg) => /^-\w*v/.test(arg)) &&
            patternAndFiles(one.args, GREP).patterns.some(
              (text) => /\.env\b/.test(text.slice(0, 200)) || (hidden && /^\^?\\?\.?env\$?$/.test(text)),
            ),
        )
      answer =
        picks ||
        commands.some(
          (one) =>
            (/^(?:echo|printf|ls|find|fd|realpath|readlink)$/.test(one.name) || (one.name === 'rg' && one.args.includes('--files'))) &&
            ((one.name === 'find' ? found(one.args) : one.args).some((arg) => isSecretFile(arg)) ||
              this.above(foldersListed(one.name, one.args), one.pipeline)),
        )
      this.named.set(pipeline, answer)
    }
    return answer
  }

  private counted = new Map<number, boolean>()
  /** `ls .env* | wc -l` */
  onlyCounts(pipeline: number): boolean {
    let answer = this.counted.get(pipeline)
    if (answer === undefined) {
      answer = (this.pipelines.get(pipeline) ?? []).some((one) => one.name === 'wc')
      this.counted.set(pipeline, answer)
    }
    return answer
  }

  /** The texts that can reach a command through its pipe. Once for each `reader`, as the answer stays the same. */
  piped(pipeline: number, program: string): string[] {
    const reader = SHELLS.has(program) ? 'sh' : PYTHON.test(program) ? 'python' : NODE.test(program) ? 'node' : program
    const commands = this.pipelines.get(pipeline) ?? []
    if (this.used.has(`${pipeline} ${reader}`) || this.used.has(`all ${reader}`)) return []
    // `done | sh`: the loop before it prints.
    const afterBlock = commands.some((one) => BLOCK_END.test(one.name))
    this.used.add(`${afterBlock ? 'all' : pipeline} ${reader}`)
    const sources = afterBlock ? this.all : commands
    spend(sources.length)
    const texts = sources.flatMap((one) => [...one.args, one.args.join(' '), one.input]).filter((text) => text.trim() !== '')
    spend(texts.reduce((sum, text) => sum + 1 + text.length / 100, 0))
    return texts.map((text) => text.replace(/\\n/g, '\n'))
  }
}

const FILE =
  'it can read an env file, or a file in a folder that has keys in it, such as the .config or .ssh folder of a home, or a login file of a home: .claude.json, .claude/.credentials.json or .git-credentials'
const LIST = 'it prints the environment'
const VALUE = 'it uses the value of a key'
const CODE = 'it runs code that reads the environment or an env file'
const SEARCH =
  'it reads through a whole folder that has keys in it, such as / or a home, or a folder that its text does not tell. Name the folder that you need'
const PROCESS = 'it reads process information, which can hold keys'
const PASSWORDS = 'it can print the saved passwords of git'
/** The check cannot follow the command. */
const UNCLEAR = 'unclear'

function problemOf(command: Simple, context: Context, depth: number): string | null {
  if (depth > 5) return UNCLEAR
  const { place } = context
  const { name, words, input, wrappers, pipeline } = command
  const args = withoutTestNames(name, command.args)
  if (name === 'printenv' || (name === '' && wrappers.includes('env'))) return LIST
  if (name === 'set' && args.length === 0) return LIST
  if (
    PRINTS_VARIABLES.has(name) &&
    (args.length === 0 || args[0]!.startsWith('-')) &&
    args.filter((arg) => !KEY_NAME.test(arg)).every((arg) => /^-[a-zA-Z]*[px][a-zA-Z]*$/.test(arg))
  )
    return LIST
  if ((name === 'declare' || name === 'typeset') && args.some((arg) => /^-\w*p/.test(arg))) return LIST
  if (name === 'compgen' && args.some((arg) => /^-\w*[ve]|^(?:variable|export)$/.test(arg))) return LIST
  // `declare -n n=ZERNIO_API_KEY` makes `n` another name of the key.
  if (/^(?:declare|typeset|local)$/.test(name) && args.some((arg) => /^-\w*n/.test(arg)) && args.some((arg) => KEY_IN_TEXT.test(arg)))
    return VALUE
  if (name === 'envsubst' && [...context.piped(pipeline, name), input].some((text) => KEY_IN_TEXT.test(text))) return VALUE
  if (/^(?:ps|pgrep)$/.test(name) && args.length > 0) return PROCESS
  // With it set, git prints the `Authorization` header, which holds the password of its helper.
  // An assignment: in front of the command, behind `env`, or after `export`. A text that only holds the words is no assignment.
  // The arguments of a program that runs another one (`fakeroot env X=1 git fetch`) can hold it too: only a program that prints its words is left out.
  const assigned = (word: string): boolean => /^GIT_TRACE_REDACT\+?=/.test(word)
  const printsWords =
    /^(?:echo|printf|grep|egrep|fgrep|rg|sed|awk|cat|head|tail|wc|ls|gh)$/.test(name) ||
    (name === 'git' && /^(?:commit|tag|log|notes|show|grep|diff|merge)$/.test(gitCommandOf(command.args)))
  if (words.slice(0, words.length - command.args.length).some(assigned) || (!printsWords && args.some(assigned))) return PASSWORDS
  // Set without `=`: `export GIT_TRACE_REDACT`, `read GIT_TRACE_REDACT`, `printf -v GIT_TRACE_REDACT 0`.
  if (
    (PRINTS_VARIABLES.has(name) || /^(?:local|read)$/.test(name) || (name === 'printf' && args[0] === '-v')) &&
    args.some((arg) => /^GIT_TRACE_REDACT$/.test(arg))
  )
    return PASSWORDS
  // `git credential-store get` and `git credential fill` print the password that a helper holds, such as the one in `~/.git-credentials`, without naming its file.
  if (/^git-credential(?:$|-)/.test(name) || (name === 'git' && namesCredentials(words, args))) return PASSWORDS

  const files = filesOf({ ...command, args })
  if (files.some((file) => context.isSecret(file))) return FILE
  // `git -C ~ diff --no-index /dev/null .ssh/id_rsa`: the files are in the folder that `-C` names.
  // Several `-C` follow each other, as `cd` does: `-C ~ -C .ssh` is `~/.ssh`.
  const gitFolders = name === 'git' ? gitFoldersOf(args) : []
  if (
    gitFolders.some((folder) =>
      files.some(
        (file) =>
          !file.startsWith('-') &&
          !file.startsWith('/') &&
          (context.isSecret(`${folder}/${file}`) || context.inside(`${folder}/${file}`, pipeline)),
      ),
    )
  )
    return FILE
  if (!NAMES_ONLY.has(name) && files.some(isProc)) return PROCESS
  const options = PATTERN_FIRST[name]
  if (files.some((file) => !file.startsWith('-') && context.inside(file, pipeline))) return FILE
  const read = foldersRead({ name, args })
  const isFed = wrappers.includes('xargs')
  if (
    read &&
    (context.above(isFed ? [...read, ...input.split(/\s+/).filter(Boolean)] : read, pipeline) ||
      (isFed && context.printed(pipeline).folder))
  )
    return SEARCH
  // `cat $(ls .env)` and `ls .env | xargs cat`: the name goes to a command that reads it.
  if (
    name !== '' &&
    name !== 'git' &&
    name !== 'gh' &&
    !COUNTS.has(name) &&
    [...args, ...command.reads].some((arg) => arg.includes('$()') && context.takes(arg, pipeline))
  )
    return FILE
  if (
    isFed &&
    !COUNTS.has(name) &&
    (context.namesSecret(pipeline) ||
      context.printed(pipeline).file ||
      input.split(/\s+/).some((word) => context.isSecret(word) || context.inside(word, pipeline)))
  )
    return FILE

  // Code that comes in through a pipe or `<(…)` is in the words of another command of the pipeline.
  const takesValue = NODE.test(name)
    ? /^(?:-r|--(?:import|require|loader|experimental-loader|conditions))$/
    : PYTHON.test(name)
      ? /^-[WX]$/
      : null
  const operand = args.find((arg, i) => !arg.startsWith('-') && !takesValue?.test(args[i - 1] ?? ''))
  const fromInput = operand === undefined || /^(?:\$\(\)|-|\/dev\/(?:stdin|fd\/0))$/.test(operand)
  const piped = (): string[] => (fromInput && input === '' ? context.piped(pipeline, name) : [])

  const readsEnv = READS_ENV.find(([program]) => program.test(name))?.[1]
  if (readsEnv) {
    const code = options
      ? patternAndFiles(args, options).patterns.map((text) => (options === JQ ? jqCode(text) : text))
      : [...args, input, ...piped()]
    for (const text of code) {
      const problem = codeReads(name, readsEnv, text, place)
      if (problem) return problem
    }
    if (NODE.test(name) && args.some((arg) => /^(?:--(?:import|require)=)?dotenv\/config$/.test(arg))) return CODE
  }
  if (name === 'gh' && args.some((arg, i) => /^(?:--jq|-q)$/.test(args[i - 1] ?? '') && JQ_ENV.test(jqCode(arg)))) return CODE

  // Shell code in an argument: `bash -c '…'`, also behind `find -exec` or `docker exec`.
  const scripts: string[] = []
  if (!NAMES_ONLY.has(name) && !options && name !== 'git' && name !== 'gh') {
    const shell = words.findIndex((word) => SHELLS.has(baseName(word)) || word === 'su' || word === 'script' || word === 'flock')
    if (shell >= 0)
      scripts.push(
        ...words.filter(
          (word, i) =>
            i > shell + 1 &&
            (/^-\w*c\w*$/.test(words[i - 1]!) || (words[i - 1] === '--' && /^-\w*c$/.test(words[i - 2]!))) &&
            word !== '--',
        ),
      )
  }
  if (name === 'eval') scripts.push(args.join(' '), ...piped())
  if (name === 'trap') scripts.push(args[0] ?? '')
  if (wrappers.includes('npx')) scripts.push(...words.filter((_, i) => /^(?:-c|--call)$/.test(words[i - 1] ?? '')))
  if (name === 'ssh') scripts.push(notOptions(args).slice(1).join(' '))
  if (wrappers.includes('watch'))
    scripts.push(
      words
        .slice(words.findIndex((word) => baseName(word) === 'watch') + 1)
        .filter((word) => !/^-|^\d/.test(word))
        .join(' '),
    )
  if (wrappers.includes('env')) scripts.push(...words.filter((_, i) => /^-\w*S$|^--split-string$/.test(words[i - 1] ?? '')))
  if (SHELLS.has(name) || ((name === 'source' || name === '.') && fromInput)) scripts.push(input, ...piped())
  for (const script of scripts) {
    const problem = script.trim() === '' ? null : check(script, place.deeper())
    if (problem) return problem
  }

  if (RUNNERS.has(name)) {
    const start = /^(?:docker|podman|docker-compose|kubectl)$/.test(name)
      ? args.findIndex((arg) => /^(?:exec|run|create|debug)$/.test(arg)) + 1 || args.length
      : name === 'find' || name === 'fd'
        ? args.findIndex((arg) => /^-(?:exec|execdir|ok|okdir|x|X)$/.test(arg)) + 1 || args.length
        : 0
    let tries = 0
    for (let i = start; i < args.length && tries < 3; i++) {
      const word = baseName(args[i])
      // `npm run env` runs a script with that name.
      if (/^(?:npm|pnpm|yarn)$/.test(name) && args[i - 1] === 'run') continue
      // `pnpm test env`, `pytest -k env`, `--workspace env`: a name of a test or a folder.
      if (
        word === 'env' &&
        /^(?:test|t|build|lint|install|i|ci|add|remove|why|ls|-k|-m|-w|--workspace|--filter|-F|--project|--dir|--cwd)$/.test(
          args[i - 1] ?? '',
        )
      )
        continue
      if (
        word !== 'env' &&
        word !== 'printenv' &&
        word !== 'cat' &&
        word !== 'git' &&
        !/^git-credential/.test(word) &&
        !SHELLS.has(word) &&
        !READS_ENV.some(([program]) => program.test(word))
      )
        continue
      tries++
      const end = args.findIndex((arg, k) => k > i && (arg === ';' || arg === '+'))
      const problem = problemOf(
        { ...simple({ ...command, words: args.slice(i, end < 0 ? undefined : end) }), nested: false },
        context,
        depth + 1,
      )
      if (problem) return problem
    }
  }
  return null
}

/**
 * The rule that this check replaces, over the whole text: `$` before the name of a Zernio key, `printenv` with such a name, or
 * such a name together with an env file or `.config`. A command that it finds passes only when the check above reads each of
 * its programs, or the program runs no text: another program can run a text in ways that this check does not know.
 */
const KEY_TEXT =
  /\$\{?ZERNIO_(?:STAFF_|RULES_)?API_KEY|\bprintenv\b[^;&|\n]{0,200}ZERNIO_|^(?=[^]*ZERNIO_(?:STAFF_|RULES_)?API_KEY)[^]*(?:(?<!\w)\.env(?![\w-]|\.(?:example|schema|sample|template)\b)|(?<!\b(?:process|meta|Bun))(?<=\w)\.env(?![\w.-])|(?<!\w)\.config\b)/
/**
 * Programs that cannot run a text, each with the options that it may have when the command names a key: exact words, no
 * other spelling. `-N` stands for a number (`head -20`). A word after `--` is no option.
 */
const NO_TEXT_RUNS: Readonly<Record<string, readonly string[]>> = {
  cat: ['-n'],
  echo: ['-n', '-e'],
  printf: [],
  grep: ['-n', '-r', '-rn', '-i', '-l', '-c', '-w', '-v', '-o', '-q', '-E', '-F', '-e', '-A', '-B', '-C'],
  rg: ['-n', '-i', '-l', '-c', '-w', '-v', '-o', '-F', '-e', '-g', '-t', '-A', '-B', '-C', '--glob', '--hidden'],
  head: ['-n', '-N'],
  tail: ['-n', '-N'],
  wc: ['-l', '-c', '-w'],
  ls: ['-l', '-a', '-la'],
  cd: [],
  mkdir: ['-p'],
}
/** Git subcommands that show no text of a file: `add` with `diff`, `show` or `log -p` would, and `grep` or `commit -F` read one. */
const NO_TEXT_GIT: Readonly<Record<string, readonly string[]>> = {
  commit: ['-m', '-q', '--allow-empty'],
  log: ['--oneline', '-N', '-n', '-S', '--stat'],
  status: ['--short', '-s'],
}
const NO_TEXT_GH: Readonly<Record<string, readonly string[]>> = {
  'pr create': ['--title', '-t', '--body', '-b', '--body-file', '-F', '--base', '-B', '--head', '-H', '--draft', '-d'],
  'pr edit': ['--title', '-t', '--body', '-b', '--body-file', '-F'],
  'pr comment': ['--body', '-b', '--body-file', '-F'],
  'pr view': [],
  'issue comment': ['--body', '-b', '--body-file', '-F'],
}

/** Each option of `words` is one of `options`. */
function knownOptions(options: readonly string[], words: readonly string[]): boolean {
  let ended = false
  for (const word of words) {
    if (ended || !word.startsWith('-') || word === '-') continue
    if (word === '--') {
      ended = true
      continue
    }
    const name = word.startsWith('--') ? word.split('=')[0]! : word
    if (!options.includes(name) && !(/^-\d{1,6}$/.test(word) && options.includes('-N'))) return false
  }
  return true
}

/** The command is one of the programs above with only their options: no keyword, assignment, function or other program. */
function runsNoText(words: readonly string[]): boolean {
  const [program, first, second] = words
  if (program === undefined) return true
  if (program === 'git') {
    const at = first === '-C' ? 3 : 1
    const options = NO_TEXT_GIT[words[at] ?? '']
    return options !== undefined && knownOptions(options, words.slice(at + 1))
  }
  if (program === 'gh') {
    const options = NO_TEXT_GH[`${first} ${second}`]
    return options !== undefined && knownOptions(options, words.slice(3))
  }
  const options = Object.hasOwn(NO_TEXT_RUNS, program) ? NO_TEXT_RUNS[program] : undefined
  return options !== undefined && knownOptions(options, words.slice(1))
}

/**
 * Main's rule stays: a command that `KEY_TEXT` finds passes only when each of its programs is on the list above, with only
 * its known options. Anything else, even a program whose text the check reads, is refused.
 */
/** A word outside quotes: no sign that the shell reads in a special way, and no glob, which can give a word that looks like an option. */
const PLAIN_WORD = /^[\w\-.\/:,+=@%^]+/
/** `|`, `||`, `&&`, `;`, a new line, `<` or `>`, `>>`, `2>`, `2>&1` with a plain path after a redirect. */
const PLAIN_SIGN = /^(?:\|\||&&|\||;|\n|\d?>&\d|\d?>>?|<)/

/**
 * The small grammar of a command that may name a key: plain words, '…', "…" with no `$` in it, the signs above, and redirects
 * to a plain path. A heredoc, `$'…'`, `${…}` with an operator, `$(…)`, `$((…))`, backticks, a glob in a
 * redirect and anything else is refused, so that the program list below sees each command that bash runs.
 */
function plainShell(text: string): boolean {
  let at = 0
  let redirect = false
  while (at < text.length) {
    const rest = text.slice(at, at + 4096)
    const space = /^[ \t]+/.exec(rest)
    if (space) {
      at += space[0].length
      continue
    }
    const sign = PLAIN_SIGN.exec(rest)
    if (sign) {
      if (redirect) return false
      redirect = /[<>]$/.test(sign[0])
      at += sign[0].length
      continue
    }
    // One word: plain parts and quotes, joined.
    const start = at
    while (at < text.length && !/[ \t\n|&;<>]/.test(text[at]!)) {
      const c = text[at]!
      if (c === "'") {
        const end = text.indexOf("'", at + 1)
        if (end < 0) return false
        at = end + 1
      } else if (c === '"') {
        at++
        while (at < text.length && text[at] !== '"') {
          tick()
          const inner = text[at]!
          if (inner === '`') return false
          if (inner === '\\') {
            if (text[at + 1] === undefined || text[at + 1] === '\n') return false
            at += 2
          } else if (inner === '$') {
            // No variable: `"$_"` is the last word of the command before, and others can be set as well.
            return false
          } else at++
        }
        if (at >= text.length) return false
        at++
      } else {
        const plain = PLAIN_WORD.exec(text.slice(at, at + 4096))
        if (!plain) return false
        at += plain[0].length
      }
    }
    if (at === start) return false
    // A redirect goes to a plain path: no glob, no quote, no variable.
    if (redirect && !/^[\w\-.\/:,+=@%^]+$/.test(text.slice(start, at))) return false
    redirect = false
  }
  return !redirect
}

function keyReference(text: string): string | null {
  if (!KEY_TEXT.test(text)) return null
  if (!plainShell(text)) return UNCLEAR
  const { commands } = parseShell(text)
  if (commands.every(({ words }) => runsNoText(words))) return null
  return 'it names a Zernio key with `$`, `printenv`, an env file or `.config`, and only a short list of programs that run no text may do that'
}

function check(text: string, place: Place): string | null {
  if (place.depth > 5) return UNCLEAR
  read(text)
  const { commands, variables } = parseShell(text)
  const namesKey = KEY_IN_TEXT.test(text) || /_(?:KEY|TOKEN)\b/.test(text)
  for (const variable of variables) {
    if (KEY_NAME.test(variable.replace(/^#/, ''))) return VALUE
    // `${!name}` gives the value of the variable that `name` names, and `${!Z*}` the names that start with Z.
    if (
      variable.length > 1 &&
      variable.startsWith('!') &&
      (namesKey || (/[*@]$/.test(variable) && KEY_STARTS.some((name) => name.startsWith(variable.slice(1, -1)))))
    )
      return VALUE
  }
  const all = commands.map(simple)
  const context = new Context(all, place)
  for (const command of all) {
    const problem = problemOf(command, context, place.depth)
    if (problem) return problem
  }
  return null
}

/** The message to refuse a command that may read the value of a key, or null. `cwd` is the folder that the shell is in. */
export function readsSecret(command: string, cwd: string = SOMEWHERE, time = MAX_TIME): string | null {
  if (command.length > MAX_COMMAND) {
    return `This command is too long to check for a read of a key (more than ${MAX_COMMAND.toLocaleString('en-US')} characters). Split it into smaller commands, and write long text to a file with the Write tool.`
  }
  let problem: string | null
  steps = 0
  characters = 0
  startTime(time)
  try {
    problem = check(command, new Place(0, { paths: [cwd], unknown: false })) ?? keyReference(command)
    // Work that took too long refuses the command, also when it found nothing.
    onTime()
  } catch {
    // Any error, also one of the limits above, refuses the command.
    problem = UNCLEAR
  } finally {
    endTime()
  }
  if (problem === null) return null
  if (problem === UNCLEAR) return 'This command is too complex to check for a read of a key. Split it into smaller commands.'
  return `The shell may not read the value of a key. This command is refused because ${problem}. A text may name a key, an env file or process.env: put a text with a $ in single quotes, search code with \`git grep\`, and change a file with the Edit or Write tool.`
}
