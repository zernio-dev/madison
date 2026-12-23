// Splits a shell command into its simple commands and their words, as bash does: quotes, `$(…)`, heredocs, pipes. So a rule
// can tell a file that a command reads from a text that only mentions it. It runs nothing and fills in no variable.

export type ShellCommand = {
  /** The words with their quotes gone. A variable stays as it is written (`$HOME/x`). */
  words: string[]
  /** The files of `<`. */
  reads: string[]
  /** The text of its heredocs and here-strings. */
  input: string
  /** It runs inside `$(…)`, backticks or `<(…)`: its output becomes part of another command. */
  nested: boolean
  /** Commands with the same number are joined by `|`, or run inside a command of that pipeline. */
  pipeline: number
}

export type ShellText = {
  commands: ShellCommand[]
  /** The names of the variables that the shell fills in: not the ones in single quotes or in a heredoc with a quoted end. */
  variables: string[]
}

/** The words that can stand before a command, as in `if [[ … ]]`. */
const KEYWORD = /^(?:if|elif|then|else|while|until|do|!|\{|time)$/
/** Deeper than any command that a person or the agent writes. */
const MAX_DEPTH = 40
/** How far `((` may look for its end, all together. */
const MAX_SCANNED = 2_000_000

/** Too deep to follow. The caller refuses such a command. */
export class ShellTextError extends Error {}

/** The time of one check, for all its parsers and the work after them. Over it, the check stops with a `ShellTextError`. */
let deadline = Number.POSITIVE_INFINITY
let ticks = 0
export function startTime(milliseconds: number): void {
  deadline = performance.now() + milliseconds
  ticks = 0
}
export function endTime(): void {
  deadline = Number.POSITIVE_INFINITY
}
export function onTime(): void {
  if (performance.now() > deadline) throw new ShellTextError('out of time')
}
/** One step of a parser or of the program reader: the clock is read at every 512th. */
export function tick(): void {
  if ((++ticks & 511) === 0) onTime()
}

type Heredoc = { command: ShellCommand; end: string; literal: boolean; tabs: boolean }

class Parser {
  private text: string
  private at = 0
  private pipeline = 0
  private pipelines = 0
  private scanned = 0
  /** Inside `$(…)`, backticks or `<(…)`. */
  private nested = false
  readonly commands: ShellCommand[] = []
  readonly variables: string[] = []
  private names = new Set<string>()

  constructor(text: string) {
    this.text = text
  }

  /** Each name once. */
  private variable(name: string): void {
    tick()
    if (this.names.has(name)) return
    this.names.add(name)
    this.variables.push(name)
  }

  /** A list inside another command, whose pipeline it belongs to. */
  private inside(end: ')' | '`', depth: number, subshell = false): Heredoc[] {
    const outer = this.pipeline
    const wasNested = this.nested
    if (!subshell) this.nested = true
    const start = this.commands.length
    this.pipeline = ++this.pipelines
    const left = this.list(end, depth)
    for (let i = start; i < this.commands.length; i++) this.commands[i]!.pipeline = outer
    this.pipeline = outer
    this.nested = wasNested
    return left
  }

  /** Reads commands up to `end`, or to the end of the text. Gives the heredocs whose text has not come yet: `(cat <<EOF)`. */
  list(end: ')' | '`' | null, depth: number): Heredoc[] {
    if (depth > MAX_DEPTH) throw new ShellTextError('the command is nested too deep')
    const fresh = (): ShellCommand => ({ words: [], reads: [], input: '', nested: this.nested, pipeline: 0 })
    let command = fresh()
    let word: string | null = null
    /** What the next word is, when it is not a word of the command. */
    let takes: 'read' | 'write' | 'input' | { tabs: boolean } | null = null
    let wordIsQuoted = false
    let heredocs: Heredoc[] = []
    let hasHeredoc = false
    /** The last sign was a `|`: a new line after it goes on with the pipeline. */
    let afterPipe = false
    /** After `case … in` or `;;`: the words up to the next `)` are a pattern. */
    let inCase = false
    /** The first word of the command that is no keyword. */
    let first: string | null = null
    /** Inside `[[ … ]]`, where `(`, `)` and `|` are signs of a pattern. */
    let inTest = false
    /** `name=` of a list in brackets: `name=(a b)`. */
    let listName: string | null = null

    const endWord = (): void => {
      if (word === null) return
      if (takes === null) {
        if (word === '[[' && !wordIsQuoted && first === null) inTest = true
        else if (word === ']]') inTest = false
        else if (word === 'in' && !wordIsQuoted && first === 'case' && command.words.length >= 2) inCase = true
        else if (word === 'esac' && !wordIsQuoted && first === null) inCase = false
        if (first === null && (wordIsQuoted || !KEYWORD.test(word))) first = word
        command.words.push(listName === null ? word : `${listName}${word}`)
      } else if (takes === 'read') command.reads.push(word)
      else if (takes === 'input') command.input += `${word}\n`
      else if (typeof takes === 'object') {
        // bash does not fill in the end word of a heredoc: one with `$(…)` or backticks is not followed.
        if (word.includes('$()')) throw new ShellTextError('the end of a heredoc has a command in it')
        heredocs.push({ command, end: word, literal: wordIsQuoted, tabs: takes.tabs })
        hasHeredoc = true
      }
      word = null
      wordIsQuoted = false
      takes = null
    }
    const endCommand = (): void => {
      endWord()
      if (command.words.length === 0 && command.reads.length === 0 && command.input === '' && !hasHeredoc) return
      if (first === 'case') inCase = command.words.at(-1) === 'in'
      first = null
      command.pipeline = this.pipeline
      this.commands.push(command)
      command = fresh()
      hasHeredoc = false
      afterPipe = false
    }
    const endPipeline = (): void => {
      endCommand()
      this.pipeline = ++this.pipelines
    }

    while (this.at < this.text.length) {
      tick()
      const c = this.text[this.at]!
      const next = this.text[this.at + 1]
      if (listName !== null && (c === ')' || c === '\n')) {
        endWord()
        if (c === ')') listName = null
        this.at++
        continue
      }
      // `[[ … ]])` and `esac|`: the sign after it is no part of a pattern.
      if ((c === ')' || c === '|') && ((inTest && word === ']]') || (inCase && word === 'esac'))) endWord()
      if (inTest && next !== c && (c === '(' || c === ')' || c === '|')) {
        word = (word ?? '') + c
        this.at++
        continue
      }
      if (c === '(' && word !== null && /^\w{1,200}\+?=$/.test(word)) {
        listName = word
        word = null
        this.at++
        continue
      }
      if (inCase && c === '|' && next !== '|') {
        endWord()
        this.at++
        continue
      }
      if (c === ')') {
        endWord()
        const opens = first === 'case'
        if (opens || (inCase && command.words.length > 0 && command.words[0] !== 'esac')) {
          // The words of a pattern are no command.
          if (!opens) {
            command = fresh()
            first = null
          }
          endPipeline()
          inCase = false
          this.at++
          continue
        }
      }
      if (c === end) {
        this.at++
        break
      }
      if (c === '\\') {
        this.at += 2
        if (next !== '\n' && next !== undefined) {
          word = (word ?? '') + next
          wordIsQuoted = true
        }
      } else if (c === "'" || (c === '$' && next === "'")) {
        word = (word ?? '') + this.singleQuoted(c === '$')
        wordIsQuoted = true
      } else if (c === '"') {
        word = (word ?? '') + this.doubleQuoted(depth)
        wordIsQuoted = true
      } else if (c === '$') {
        word = (word ?? '') + this.dollar(depth)
      } else if (c === '`') {
        word = `${word ?? ''}${this.backquoted(depth)}`
      } else if (c === '\n') {
        endCommand()
        if (!afterPipe) this.pipeline = ++this.pipelines
        this.at++
        for (const heredoc of heredocs) this.heredoc(heredoc, depth)
        heredocs = []
      } else if (c === ' ' || c === '\t' || c === '\r') {
        endWord()
        this.at++
      } else if (c === '#' && word === null) {
        while (this.at < this.text.length && this.text[this.at] !== '\n' && !(end === '`' && this.text[this.at] === '`')) this.at++
      } else if ((c === '<' || c === '>') && next === '(') {
        this.at += 2
        this.inside(')', depth + 1)
        word = `${word ?? ''}$()`
      } else if (c === '<' || c === '>') {
        // `2>` and `2<`: the number is not a word of the command.
        if (word !== null && /^\d+$/.test(word)) word = null
        endWord()
        const sign = /^(?:<<<|<<-|<<|<>|<&|<|>>|>&|>\||>)/.exec(this.text.slice(this.at, this.at + 3))![0]
        this.at += sign.length
        takes =
          sign === '<<<'
            ? 'input'
            : sign === '<<' || sign === '<<-'
              ? { tabs: sign === '<<-' }
              : sign === '<' || sign === '<>'
                ? 'read'
                : 'write'
      } else if (c === '(') {
        endCommand()
        if (next !== '(' || !this.arithmetic(depth)) {
          this.at++
          heredocs.push(...this.inside(')', depth + 1, true))
        }
      } else if (c === '|' && next !== '|') {
        endCommand()
        afterPipe = true
        this.at += next === '&' ? 2 : 1
      } else if (c === ';' || c === '|' || c === ')') {
        endPipeline()
        if (c === ';' && next === ';') inCase = true
        this.at += next === c && c !== ')' ? 2 : 1
      } else if (c === '&') {
        // `&>file` writes both outputs to a file.
        if (next !== '>') endPipeline()
        this.at++
      } else {
        word = (word ?? '') + c
        this.at++
      }
    }
    endCommand()
    return heredocs
  }

  private singleQuoted(escapes: boolean): string {
    this.at += escapes ? 2 : 1
    let out = ''
    while (this.at < this.text.length && this.text[this.at] !== "'") {
      tick()
      if (escapes && this.text[this.at] === '\\') out += this.escape()
      else out += this.text[this.at++]!
    }
    this.at++
    return out
  }

  /** One `\…` of `$'…'`. */
  private escape(): string {
    const [all, hex, long, octal, sign = ''] = /^\\(?:x([0-9a-f]{1,2})|u([0-9a-f]{1,4})|([0-7]{1,3})|([^]?))/i.exec(
      this.text.slice(this.at, this.at + 8),
    )!
    this.at += all.length
    if (hex ?? long) return String.fromCharCode(parseInt((hex ?? long)!, 16))
    if (octal) return String.fromCharCode(parseInt(octal, 8))
    return { n: '\n', t: '\t', r: '\r' }[sign] ?? sign
  }

  private doubleQuoted(depth: number): string {
    this.at++
    let out = ''
    while (this.at < this.text.length && this.text[this.at] !== '"') {
      tick()
      const c = this.text[this.at]!
      if (c === '\\') {
        const next = this.text[this.at + 1] ?? ''
        out += '"\\$`'.includes(next) ? next : next === '\n' ? '' : `\\${next}`
        this.at += 2
      } else out += this.live(c, depth)
    }
    this.at++
    return out
  }

  /** One character of a text in which the shell still fills in variables and commands. */
  private live(c: string, depth: number): string {
    if (c === '$') return this.dollar(depth, true)
    if (c === '`') return this.backquoted(depth)
    this.at++
    return c
  }

  /**
   * `` `…` ``, as bash reads it: the text up to the next backtick without a `\` before it. In that text a `\` before `$`,
   * `` ` `` or `\` goes away, and the rest runs as commands, with their own backticks.
   */
  private backquoted(depth: number): string {
    let end = this.at + 1
    while (end < this.text.length && this.text[end] !== '`') end += this.text[end] === '\\' ? 2 : 1
    const body = this.text.slice(this.at + 1, Math.min(end, this.text.length))
    this.at = end + 1
    this.commandText(body.replace(/\\([$`\\])/g, '$1'), depth + 1)
    return '$()'
  }

  /** `$NAME`, `${NAME…}`, `$(…)`, `$((…))`, or a plain `$`. */
  private dollar(depth: number, quoted = false): string {
    const start = this.at
    this.at++
    const next = this.text[this.at]
    if (next === '(') {
      if (this.text[this.at + 1] !== '(' || !this.arithmetic(depth)) {
        this.at++
        this.inside(')', depth + 1)
      }
      return '$()'
    }
    if (next === '[') {
      const close = this.find(']', this.at)
      const body = this.text.slice(this.at + 1, close)
      this.at = close + 1
      this.filledText(body, depth, this.pipeline)
      return '$()'
    }
    if (next === '{') {
      this.at++
      // `${!Z*}` gives the names that start with Z.
      const name = /^(?:![A-Za-z_]\w*[*@]|[!#]?\w*)/.exec(this.text.slice(this.at, this.at + 200))![0]
      // `${!list[@]}` gives the indexes of a list.
      this.variable(/^\[[@*]\]/.test(this.text.slice(this.at + name.length, this.at + name.length + 3)) ? name.replace(/^!/, '') : name)
      this.at += name.length
      while (this.at < this.text.length && this.text[this.at] !== '}') {
        const c = this.text[this.at]!
        if (c === '\\') this.at += 2
        // `$'…'` has its own escapes there: not followed.
        else if (c === '$' && this.text[this.at + 1] === "'") throw new ShellTextError("$'…' inside ${…}")
        else if (c === "'" && !quoted) this.singleQuoted(false)
        else if (depth >= MAX_DEPTH) throw new ShellTextError('the command is nested too deep')
        else if (c === '"') this.doubleQuoted(depth + 1)
        else this.live(c, depth + 1)
      }
      this.at++
      return this.text.slice(start, this.at)
    }
    let name = ''
    for (;;) {
      const part = /^\w+/.exec(this.text.slice(this.at, this.at + 200))?.[0] ?? ''
      name += part
      this.at += part.length
      // A name goes on after a line continuation.
      if (name !== '' && this.text.startsWith('\\\n', this.at)) this.at += 2
      else if (part === '') break
    }
    if (name) this.variable(name)
    return `$${name}`
  }

  /** Where `sign` comes next, or the end of the text. */
  private find(sign: string, from: number): number {
    const at = this.text.indexOf(sign, from)
    return at < 0 ? this.text.length : at
  }

  /** `((…))`: numbers and names, where `<<` is not a heredoc. False when it is a subshell in a subshell: `((a) | b)`. */
  private arithmetic(depth: number): boolean {
    let open = 0
    let end = this.at
    for (; end < this.text.length; end++) {
      if (++this.scanned > MAX_SCANNED) throw new ShellTextError('too many (( )) to follow')
      tick()
      const c = this.text[end]
      if (c === '(') open++
      else if (c === ')' && --open === 1) break
    }
    // The inner `(` is closed: the sign after it decides.
    if (this.text[end + 1] !== ')') return false
    const body = this.text.slice(this.at + 2, end)
    for (const [name] of body.matchAll(/[A-Za-z_]\w*/g)) this.variable(name)
    this.at = end + 2
    this.filledText(body, depth, this.pipeline)
    return true
  }

  /** A text that runs as commands of the current pipeline. */
  private commandText(text: string, depth: number): void {
    if (depth > MAX_DEPTH) throw new ShellTextError('the command is nested too deep')
    const inner = new Parser(text)
    inner.nested = true
    inner.list(null, depth + 1)
    for (const command of inner.commands) {
      command.pipeline = this.pipeline
      this.commands.push(command)
    }
    for (const name of inner.variables) this.variable(name)
  }

  /** A text in which the shell fills in variables and commands, as in double quotes, but where a quote sign is only a sign. */
  private filledText(text: string, depth: number, pipeline: number): void {
    if (depth > MAX_DEPTH) throw new ShellTextError('the command is nested too deep')
    const inner = new Parser(text)
    inner.nested = true
    inner.filled(depth + 1)
    for (const command of inner.commands) {
      command.pipeline = pipeline
      this.commands.push(command)
    }
    for (const name of inner.variables) this.variable(name)
  }

  private heredoc({ command, end, literal, tabs }: Heredoc, depth: number): void {
    const lines: string[] = []
    while (this.at < this.text.length) {
      tick()
      const newline = this.text.indexOf('\n', this.at)
      const raw = this.text.slice(this.at, newline < 0 ? this.text.length : newline)
      this.at = newline < 0 ? this.text.length : newline + 1
      const line = tabs ? raw.replace(/^\t+/, '') : raw
      // With Windows line ends, the end is `EOF\r`.
      if (line === end || line === `${end}\r`) break
      lines.push(line)
    }
    const body = lines.join('\n')
    // Where the shell fills the text in, it also takes the `\` of `\$` away.
    command.input += `${literal ? body : body.replace(/\\([$`\\]|\n)/g, (_, sign: string) => (sign === '\n' ? '' : sign))}\n`
    if (!literal) this.filledText(body, depth, command.pipeline)
  }

  private filled(depth: number): void {
    while (this.at < this.text.length) {
      tick()
      if (this.text[this.at] === '\\') this.at += 2
      else this.live(this.text[this.at]!, depth)
    }
  }
}

export function parseShell(text: string): ShellText {
  const parser = new Parser(text)
  parser.list(null, 0)
  return { commands: parser.commands, variables: parser.variables }
}
