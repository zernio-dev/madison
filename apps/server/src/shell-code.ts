// What the texts in a short program (`python3 -c`, `node -e`) are used for: whether a path in quotes reaches a call that opens
// it, through brackets, variables, loops and functions of the program. It knows no grammar, only names, brackets and lines.

import { tick } from './shell-words.ts'

/** One open bracket: `os.walk(` has the name `os.walk`, a list or a plain bracket has none. */
type Bracket = {
  sign: string
  name: string
  /** What is called on its result: `(a / b).read_text()`. */
  methods: string[]
  /** `a().b()`: for `b`, the bracket of `a`. */
  on: Bracket | null
  /** `files.map(`: where the program names `files`. */
  receiver: CodeUse | null
  /** The names that get what is in it: `f` of `['a', 'b'].map((f) => …)`. */
  feeds: string[]
  /** The same, place by place: `[a, b]` of `[['x', 'y']].map(([a, b]) => …)`. */
  spreads: string[][]
  /** How many commas it has so far. */
  commas: number
  startsShell: boolean
  isTested: boolean
  hasChildProcess: boolean
}

/** A text or a name in the program, with the brackets around it, the inner one first. */
export type CodeUse = {
  brackets: Bracket[]
  targets: readonly string[]
  methods: string[]
  feeds: string[]
  spreads: string[][]
  /** Its place in the inner bracket. */ index: number
  /** Its place in each of `brackets`. */ places: number[]
  /** The value of `input=`, which the program gets as its input. */ isInput: boolean
}

export type CodeText = CodeUse & {
  text: string
  /** The value of `cwd=` or `cwd:`. */
  isFolder: boolean
  /** A name is compared with it: `n.startsWith('.env')`, `n not in ('.env', 'a')`. So only a yes or no goes on. */
  isTested: boolean
  /** It comes after a `+`: `dir + '/' + name`. So a path does not start with it. */
  isAdded: boolean
}

/** More brackets than this around one text are not followed. */
const MAX_BRACKETS = 12
/** They only ask about a path. */
const ASKS = /(?:^|\.)(?:exists|existsSync|is_?file|is_?dir|lexists|basename|with_name|relative_to)$/
/** They give each thing of a list to a function: `files.map((f) => …)`. */
const EACH = /\.(?:forEach|map|flatMap|filter|some|every|find\w*|reduce|then)$/
/** The function in the brackets after it: its parameters, or its name. */
const CALLBACK = /^\s*(?:async\s+)?(?:function\s*\w*\s*)?(?:\(([^()]{0,200})\)|([\w$]+)\s*(?:=>|[,)]))/
const RUNS =
  /^(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|readFile|readFileSync|check_output|check_call|run|Popen|popen|system|open)$/
/** A regular expression of node, where a value can start. */
const PATTERN = /\/(?![/*])(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.){0,300}\]){1,500}\//y
const ADDS = /^([\w$]+)\.(?:append|extend|insert|add|push|unshift)$/
const TESTS = /\.(?:startswith|startsWith|endswith|endsWith|includes|match|test|fnmatch)$/
const TYPED = /(?:^|[\n;{(,])[ \t]*(?:(?:const|let|var)\s+)?([\w$]+)\s*:\s*[\w$.<>|[\] ]{1,80}$/
const SEVERAL = /(?:^|[\n;])[ \t]*([\w$]{1,40}(?:[ \t]*,[ \t]*[\w$]{1,40}){1,8})[ \t]*$/
const INPUT = /\binput\s*[:=]\s*$/
const HOME_CALL = /(?:^|\.)(?:home|homedir)$/

/** The texts in quotes of program code, and the code with those texts empty. An f-string and a filled-in template are code too. */
export function stringsOf(code: string, comments: 'python' | 'node' | null = null): { strings: string[]; bare: string; starts: number[] } {
  const strings: string[] = []
  /** Where each text starts in `bare`. */
  const starts: number[] = []
  const bare: string[] = []
  let length = 0
  const add = (part: string): void => {
    bare.push(part)
    length += part.length
  }
  for (let at = 0; at < code.length;) {
    tick()
    const sign = code[at]!
    // A quote sign in a comment opens no text. For node only where no regular expression can hold the `//`.
    const isComment =
      comments === 'python'
        ? sign === '#'
        : comments === 'node' && sign === '/' && code[at + 1] === '/' && /^[\s;,{}()]?$/.test(code[at - 1] ?? '')
    if (isComment) {
      const end = code.indexOf('\n', at)
      at = end < 0 ? code.length : end
      continue
    }
    if (comments === 'node' && sign === '/' && code[at + 1] === '*') {
      const end = code.indexOf('*/', at + 2)
      at = end < 0 ? code.length : end + 2
      continue
    }
    if (comments === 'node' && sign === '/' && /(?:^|[(,=:[!&|?{};\n]|\breturn)\s*$/.test(code.slice(Math.max(0, at - 12), at))) {
      PATTERN.lastIndex = at
      const pattern = PATTERN.exec(code)?.[0]
      if (pattern) {
        // A quote sign in it opens no text.
        add(pattern.replace(/["'`]/g, ' '))
        at += pattern.length
        continue
      }
    }
    if (sign !== '"' && sign !== "'" && sign !== '`') {
      add(sign)
      at++
      continue
    }
    const triple = sign !== '`' && code.startsWith(sign.repeat(3), at)
    const quote = triple ? sign.repeat(3) : sign
    let end = at + quote.length
    while (end < code.length && !code.startsWith(quote, end) && (triple || sign === '`' || code[end] !== '\n'))
      end += code[end] === '\\' ? 2 : 1
    const text = code.slice(at + quote.length, end)
    const closed = code.startsWith(quote, end)
    if (closed) {
      strings.push(text)
      starts.push(length)
    }
    const isCode = !closed || (sign === '`' && text.includes('${')) || /(?:^|\W)[rb]?f[rb]?$/i.test(code.slice(Math.max(0, at - 3), at))
    add(isCode ? `${quote}${text}${quote}` : `${quote}${quote}`)
    at = end + quote.length
  }
  return { strings, bare: bare.join(''), starts }
}

export class ProgramCode {
  readonly bare: string
  readonly texts: CodeText[] = []
  /** Where the program goes to the home of its user: `Path.home()`, `os.homedir()`. */
  readonly homes: CodeText[] = []
  private names = new Map<string, CodeUse[]>()
  /** The functions of the program, with their parameters. Null when the text does not tell them. */
  private functions = new Map<string, string[] | null>()
  /** The ones that take any number of things: `def run(*args)`. */
  private takesMany = new Set<string>()
  /** Other names of calls: `sh` of `const { execSync: sh } = …`. */
  private aliases = new Map<string, string>()
  private calls = new Set<string>()
  private reaching = new Map<RegExp, Set<string>>()
  private answers = new Map<RegExp, boolean>()
  private spend: (count: number) => void

  /** `spend` counts the steps, and throws when there are too many. */
  constructor(code: string, language: 'python' | 'node', spend: (count: number) => void) {
    this.spend = spend
    const { strings, bare, starts } = stringsOf(code, language)
    this.bare = bare
    for (const [, name, alias] of bare.matchAll(/\b(\w{3,40})(?:\s*:\s*|\s+as\s+)([\w$]{1,40})(?=\s*(?:[,})\n;]|$))/g))
      if (RUNS.test(name!)) this.aliases.set(alias!, name!)
    for (const [, alias, name] of bare.matchAll(/\b([\w$]{1,40})\s*=\s*[\w$.()"']{0,80}?\b(\w{3,40})[ \t]*(?=[\n;,]|$)/g))
      if (RUNS.test(name!) && alias !== name) this.aliases.set(alias!, name!)
    this.read(strings, starts)
  }

  private read(strings: string[], starts: number[]): void {
    const { bare } = this
    const open: Bracket[] = []
    /** For each depth of brackets, the names that get the value: `a = …`, `for a in …`. */
    const targets: string[][] = [[]]
    let closed: { bracket: Bracket; at: number } | null = null
    let lastName = ''
    let looped: string[] | null = null
    let defines = false
    let ownFunction = ''
    let text = 0
    const use = (): CodeUse => ({
      brackets: open.slice(-MAX_BRACKETS).reverse(),
      targets: targets.slice(-MAX_BRACKETS).findLast((names) => names.length > 0) ?? [],
      methods: [],
      feeds: [],
      spreads: [],
      index: open.at(-1)?.commas ?? 0,
      places: open
        .slice(-MAX_BRACKETS)
        .reverse()
        .map(({ commas }) => commas),
      isInput: false,
    })
    const word = /[A-Za-z_$][\w$]*/y
    for (let at = 0; at < bare.length; at++) {
      tick()
      if (starts[text] === at) {
        const value = strings[text++]!
        this.texts.push({
          ...use(),
          text: value,
          isFolder: /\bcwd\s*[:=]\s*$/.test(bare.slice(Math.max(0, at - 20), at)),
          isInput: INPUT.test(bare.slice(Math.max(0, at - 20), at)),
          isTested:
            open.at(-1)?.isTested === true ||
            /(?:[=!]=|\bnot\s+in)\s*$/.test(bare.slice(Math.max(0, at - 12), at)) ||
            /^["'`]{2}(?:["'`]{4})?\s+(?:not\s+)?in\b/.test(bare.slice(at, at + 24)),
          isAdded: /\+\s*$/.test(bare.slice(Math.max(0, at - 10), at)),
        })
        if (/^(?:node:)?child_process$/.test(value) && open.length > 0) open.at(-1)!.hasChildProcess = true
        if (/^(?:\/bin\/)?(?:ba|z|da)?sh$/.test(value) && open.length > 0) for (const bracket of open.slice(-2)) bracket.startsShell = true
      }
      const c = bare[at]!
      word.lastIndex = at
      const name = word.exec(bare)?.[0]
      if (name) {
        at += name.length - 1
        if (defines) {
          this.define([name], /^\s*\(([^()]{0,300})\)/.exec(bare.slice(at + 1, at + 310))?.[1])
          ownFunction = name
        }
        defines = name === 'def' || name === 'function'
        if (name === 'lambda') {
          this.define(use().targets, /^\s*([^:()]{0,200}):/.exec(bare.slice(at + 1, at + 210))?.[1])
        }
        if (name === 'for') looped = []
        else if ((name === 'in' || name === 'of') && looped) {
          targets[open.length] = looped
          looped = null
        } else if (name === 'return' && ownFunction) targets[open.length] = [ownFunction]
        else if (!/^(?:const|let|var|await|async)$/.test(name)) {
          looped?.push(name)
          lastName = name
          const one = use()
          one.isInput = INPUT.test(bare.slice(Math.max(0, at - name.length - 20), at - name.length + 1))
          const method = /^(?:\s*\.\w{1,40}){0,4}?\s*\.(\w{1,40})\s*\(/.exec(bare.slice(at + 1, at + 200))?.[1]
          if (method) one.methods.push(method)
          const uses = this.names.get(name)
          if (uses) uses.push(one)
          else this.names.set(name, [one])
        }
        continue
      }
      if (c === '(' || c === '[' || c === '{') {
        let called = c === '(' ? (/[\w.$]+\s*$/.exec(bare.slice(Math.max(0, at - 90), at))?.[0].trim() ?? '') : ''
        const on = called.startsWith('.') && closed && bare.slice(closed.at + 1, at).trim() === called ? closed.bracket : null
        if (called === '.exec' && on?.hasChildProcess) called = 'child_process.exec'
        called = this.aliases.get(called) ?? called
        const receiver = on ? null : (this.names.get(/^([\w$]+)\./.exec(called)?.[1] ?? '')?.at(-1) ?? null)
        const bracket: Bracket = {
          sign: c,
          name: called,
          methods: [],
          on,
          receiver,
          feeds: [],
          spreads: [],
          commas: 0,
          startsShell: false,
          isTested:
            TESTS.test(called) ||
            /\bnot\s+in\s*$/.test(bare.slice(Math.max(0, at - 12), at)) ||
            /\b(?:if|and|or)\s[^\n:]{0,60}\sin\s*$/.test(bare.slice(Math.max(0, at - 70), at)),
          hasChildProcess: false,
        }
        const [, parameters, only] = (EACH.test(called) && CALLBACK.exec(bare.slice(at + 1, at + 260))) || []
        const several = parametersOf(parameters) ?? []
        const isSpread = /^\s*\[/.test(parameters ?? '')
        const fed = only ? [only] : isSpread ? [] : several
        for (let one: Bracket | null = bracket, steps = 0; one && steps < MAX_BRACKETS; one = one.on, steps++) {
          tick()
          if (one !== bracket) {
            one.methods.push(called.slice(1))
            // `['.env', 'a'].includes(n)`
            if (one === on && one.sign === '[' && TESTS.test(called))
              for (const text of this.texts.slice(-20)) if (text.brackets[0] === one) text.isTested = true
            one.feeds.push(...fed)
            if (isSpread) one.spreads.push(several)
          }
          one.receiver?.feeds.push(...fed)
          if (isSpread) one.receiver?.spreads.push(several)
        }
        if (called) this.calls.add(called)
        open.push(bracket)
        // `files.append('x')`
        const list = ADDS.exec(called)?.[1]
        targets[open.length] = list ? [list] : []
        if (HOME_CALL.test(called))
          this.homes.push({
            ...use(),
            text: '~',
            isFolder: /\bcwd\s*[:=]\s*[\w.]*$/.test(bare.slice(Math.max(0, at - 60), at)),
            isTested: false,
            isAdded: false,
          })
      } else if (c === ',') {
        if (open.length > 0) open.at(-1)!.commas++
      } else if (c === ')' || c === ']' || c === '}') {
        const bracket = open.pop()
        if (bracket) closed = { bracket, at }
        targets.length = open.length + 1
      } else if (c === '=' && bare[at + 1] === '>') {
        const [, several, one] = /(?:\(([^()]{0,300})\)|([\w$]+))\s*$/.exec(bare.slice(Math.max(0, at - 310), at)) ?? []
        this.define(targets[open.length]!, several ?? one)
      } else if (c === '=' && bare[at + 1] !== '=' && !/[=!<>]/.test(bare[at - 1] ?? '')) {
        // `p: str = 'x'`
        const typed = TYPED.exec(bare.slice(Math.max(0, at - 160), at))?.[1]
        // `a, b = 'x', 'y'`
        const several = SEVERAL.exec(bare.slice(Math.max(0, at - 160), at))?.[1]
        targets[open.length] = typed ? [typed] : several ? several.split(',').map((one) => one.trim()) : lastName ? [lastName] : []
      } else if (c === ';' || c === '\n') {
        if (open.length === 0 || open.at(-1)!.sign === '{') targets[open.length] = []
        looped = null
      }
    }
  }

  private define(names: readonly string[], parameters: string | undefined): void {
    for (const name of names) {
      this.spend(1 + (parameters?.length ?? 0) / 100)
      this.functions.set(name, parametersOf(parameters))
      if (/\*|\.\.\./.test(parameters ?? '')) this.takesMany.add(name)
    }
  }

  /** The bracket of a call to a function of the program that takes any number of things: `run('cat', 'x')`. */
  callOfMany(one: CodeUse): Bracket | undefined {
    return one.brackets.find(({ name }) => this.takesMany.has(name))
  }

  private goesStraight(one: CodeUse, calls: RegExp): boolean {
    if (one.brackets.some(({ name }) => ASKS.test(name))) return false
    if (one.methods.some((name) => calls.test(name))) return true
    return one.brackets.some(({ name, methods }) => {
      if (methods.length > 0 && methods.every((method) => ASKS.test(method))) return false
      // A function of the program that does not tell its parameters.
      return calls.test(name) || methods.some((method) => calls.test(method)) || (this.functions.get(name) === null && this.has(calls))
    })
  }

  /** The program calls one of these somewhere. */
  has(calls: RegExp): boolean {
    let answer = this.answers.get(calls)
    if (answer === undefined) {
      answer = [...this.calls].some((name) => calls.test(name))
      this.answers.set(calls, answer)
    }
    return answer
  }

  /** The other names that get its value: the parameters of a callback, and the one of each function of the program that it goes to. */
  private given(one: CodeUse): string[] {
    const names = [...one.feeds, ...one.spreads.flat()]
    for (const [i, { name, feeds, spreads }] of one.brackets.entries()) {
      names.push(...feeds)
      // In `[['a', 'b']]` the inner list is the thing that a callback gets.
      for (const spread of spreads) names.push(...(i === 1 && spread[one.index] !== undefined ? [spread[one.index]!] : spread))
      const parameters = this.functions.get(name)
      if (!parameters) continue
      const parameter = parameters[one.places[i]!] ?? (this.takesMany.has(name) ? parameters.at(-1) : undefined)
      names.push(...(parameter === undefined ? parameters : [parameter]))
    }
    this.spend(names.length / 20)
    return names
  }

  /** In a table, `[('a', 'b')]`, only the name at its place gets the text: `for x, y in …`. Null when it is in no table. */
  private place(one: CodeUse, reaching: Set<string>, calls: RegExp): boolean | null {
    const [inner, outer] = one.brackets
    if (!inner || !outer || inner.name || outer.name || inner.sign === '{' || outer.sign === '{' || one.targets.length === 0) return null
    if (one.targets.length > 1) return one.index < one.targets.length ? reaching.has(one.targets[one.index]!) : null
    const uses = this.names.get(one.targets[0]!) ?? []
    this.spend(uses.length)
    if (!uses.some((used) => used.targets.length > 1 || used.spreads.length > 0)) return null
    return uses.some((used) => {
      if (this.goesStraight(used, calls) || used.feeds.some((name) => reaching.has(name))) return true
      const lists = [...used.spreads, ...(used.targets.length > 0 ? [used.targets] : [])]
      return lists.some((names) =>
        names.length > 1 && one.index < names.length ? reaching.has(names[one.index]!) : names.some((name) => reaching.has(name)),
      )
    })
  }

  /**
   * A text or a name reaches one of these calls: in its brackets, or in a variable that does. `calls` is tried on
   * `os.walk` as a whole. `passes` leaves out a use that does not count.
   */
  reaches(one: CodeUse & { isTested?: boolean }, calls: RegExp, passes?: (use: CodeUse) => boolean): boolean {
    if (one.isTested) return false
    if (this.goesStraight(one, calls)) return true
    let names = this.reaching.get(calls)
    if (!names) {
      names = new Set<string>()
      // `a, b = c, d` has one list of targets. Each name of the statement goes to that list once, so the work stays small.
      const from = new Map<string, Set<readonly string[]>>()
      const members = new Map<readonly string[], Set<string>>()
      const flows = (name: string, targets: readonly string[]): void => {
        if (targets.length === 0) return
        let names = members.get(targets)
        if (!names) {
          this.spend(targets.length / 20)
          members.set(targets, (names = new Set()))
          for (const target of targets) from.set(target, (from.get(target) ?? new Set()).add(targets))
        }
        names.add(name)
      }
      for (const [name, uses] of this.names) {
        this.spend(uses.length / 10)
        for (const used of uses) {
          tick()
          if (passes && !passes(used)) continue
          if (this.goesStraight(used, calls)) names.add(name)
          flows(name, used.targets)
          for (const given of this.given(used)) flows(name, this.alone(given))
        }
      }
      const done = new Set<readonly string[]>()
      // `names` grows while it is read.
      for (const name of names)
        for (const targets of from.get(name) ?? []) {
          tick()
          if (done.has(targets)) continue
          done.add(targets)
          for (const source of members.get(targets)!) names.add(source)
        }
      this.reaching.set(calls, names)
    }
    const reaching = names
    const isReached = (name: string): boolean => reaching.has(name) || (this.functions.has(name) && this.has(calls))
    const inTable = this.place(one, reaching, calls)
    if (inTable !== null) return inTable || one.brackets.some(({ feeds }) => feeds.some(isReached))
    this.spend(one.targets.length / 20)
    return one.targets.some((target) => reaching.has(target)) || this.given(one).some(isReached)
  }

  private single = new Map<string, readonly string[]>()
  /** The list of one name, always the same one. */
  private alone(name: string): readonly string[] {
    let list = this.single.get(name)
    if (!list) this.single.set(name, (list = [name]))
    return list
  }
}

/** The names in `a, b: str = 1`. Null when the text does not tell them, as for `{ a }`. */
function parametersOf(text: string | undefined): string[] | null {
  if (text === undefined || text.includes('{')) return null
  return text
    .split(',')
    .map((part) => /[A-Za-z_$][\w$]*/.exec(part)?.[0] ?? '')
    .filter(Boolean)
}
