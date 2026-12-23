// The words of the command line.

import { COMMAND } from './command.mjs'

const VERBS = ['install', 'start', 'update', 'stop', 'status', 'claude-login', 'uninstall']

/** Flags that would put a secret in the command line, where `ps` and the shell history show it. */
const SECRET_FLAGS = new Set([
  '--zernio-key',
  '--zernio-api-key',
  '--api-key',
  '--key',
  '--claude-api-key',
  '--anthropic-api-key',
  '--claude-token',
  '--token',
  '--oauth-token',
  '--openai-api-key',
  '--openai-key',
  '--gemini-api-key',
  '--gemini-key',
])
/** Alone, or as NAME=key; not a web address with one of these in it (`?lang=sk-SK`). */
const SECRET_SHAPE = /^(?:[\w-]+=)?(sk-|sk_|zk_|AIza|AQ\.)/
export const NO_SECRET_ARGS =
  'Do not give a secret in the command line: it shows in `ps` and in the shell history. Put it in a file and use --zernio-key-file <path>, --claude-api-key-file <path>, --claude-token-file <path>, or --openai-api-key-file <path>, or set ZERNIO_API_KEY, ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, OPENAI_API_KEY or GEMINI_API_KEY.'

const VALUE_FLAGS = [
  '--dir',
  '--company',
  '--name',
  '--from',
  '--zernio-key-file',
  '--claude-api-key-file',
  '--claude-token-file',
  '--provider',
  '--openai-api-key-file',
  '--brain-zip',
  '--brain-website',
  '--brand',
  '--starter-rules',
]

/** The choices of --starter-rules. */
const STARTER_RULES = ['accept-all', 'skip']

/** The choices of --provider (docs/user/model-providers.md). */
const PROVIDERS = ['claude', 'codex', 'gemini']

/**
 * `madison [verb] [--dir <folder>] [--company <name>] [--no-open] [--yes] [--web] [--terminal] [--fresh] [--zernio-key-file <path>]
 * [--claude-api-key-file <path>] [--claude-token-file <path>] [--provider claude|codex|gemini] [--openai-api-key-file <path>]
 * [--brain-zip <path> | --brain-website <url> [--brand <name>]]
 * [--starter-rules accept-all|skip]`
 * The browser asks for everything (`web`) unless --terminal (the questions of setup in the terminal) or --yes (no questions at all).
 * `--from <file.tar.gz>` is for the tests: it uses that archive in place of the download.
 * Returns `{ error }` for a word that it does not know, and for a secret in the command line.
 */
export function parseArgs(argv) {
  const out = {
    verb: 'install',
    dir: null,
    company: null,
    open: true,
    yes: false,
    web: false,
    terminal: false,
    fresh: false,
    from: null,
    zernioKeyFile: null,
    claudeApiKeyFile: null,
    claudeTokenFile: null,
    provider: null,
    openaiApiKeyFile: null,
    brainZip: null,
    brainWebsite: null,
    brand: null,
    starterRules: null,
    help: false,
    version: false,
  }
  let sawVerb = false
  let sawWeb = false
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]
    let inline
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1
    if (eq > 0) {
      inline = arg.slice(eq + 1)
      arg = arg.slice(0, eq)
    }
    if (SECRET_FLAGS.has(arg) || SECRET_SHAPE.test(inline ?? '') || (inline === undefined && SECRET_SHAPE.test(argv[i])))
      return { error: NO_SECRET_ARGS }
    if (arg === '--help' || arg === '-h' || arg === 'help') out.help = true
    else if (arg === '--version' || arg === '-v') out.version = true
    else if (arg === '--no-open') out.open = false
    else if (arg === '--yes' || arg === '-y') out.yes = true
    else if (arg === '--web') sawWeb = true
    else if (arg === '--terminal') out.terminal = true
    else if (arg === '--fresh') out.fresh = true
    else if (VALUE_FLAGS.includes(arg)) {
      let v = inline
      if (v === undefined) {
        v = argv[i + 1]
        if (v === undefined || v.startsWith('--')) return { error: `${arg} needs a value` }
        i++
      }
      if (SECRET_SHAPE.test(v)) return { error: NO_SECRET_ARGS }
      if (v === '') return { error: `${arg} needs a value` }
      const key = arg === '--name' ? 'company' : arg.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())
      out[key] = v
    } else if (VERBS.includes(arg) && !sawVerb) {
      out.verb = arg
      sawVerb = true
    } else return { error: `I do not know "${argv[i]}". Run ${COMMAND} --help.` }
  }
  if (sawWeb && out.yes) return { error: '--web asks in the browser, and --yes asks nothing anywhere: use one of them.' }
  if (out.terminal && (sawWeb || out.yes)) return { error: '--terminal asks in the terminal: it does not go with --web or --yes.' }
  if (out.fresh && out.yes) return { error: '--fresh deletes data, so it asks you to confirm in the terminal: it does not go with --yes.' }
  if (out.fresh && out.verb !== 'install') return { error: `--fresh goes with the install only: ${COMMAND} --fresh` }
  if (out.brainZip && out.brainWebsite) return { error: '--brain-zip and --brain-website are two ways to fill the brain: use one of them.' }
  if (out.brand && !out.brainWebsite) return { error: '--brand goes with --brain-website: the brand of that website.' }
  if ((out.brainZip || out.brainWebsite) && (!out.yes || out.verb !== 'install'))
    return { error: '--brain-zip and --brain-website go with install --yes. In the browser, the set-up page has the Brain step.' }
  if (out.starterRules && !STARTER_RULES.includes(out.starterRules))
    return { error: '--starter-rules takes accept-all (save every suggested rule, turned on) or skip.' }
  if (out.starterRules && (!out.yes || out.verb !== 'install'))
    return { error: '--starter-rules goes with install --yes. In the browser, the set-up page has the Starter rules step.' }
  if (out.provider && !PROVIDERS.includes(out.provider)) return { error: '--provider takes claude, codex (OpenAI) or gemini.' }
  out.web = !out.yes && !out.terminal
  if (out.web && (out.company || out.zernioKeyFile || out.claudeApiKeyFile || out.claudeTokenFile))
    return {
      error:
        'The browser asks for Zernio, the company name and the Claude login: leave out --company and the key files, or add --yes (no questions) or --terminal.',
    }
  if (out.web && (out.provider || out.openaiApiKeyFile))
    return {
      error:
        'The browser has the model provider and its key in the Claude step: leave out --provider and the key files, or add --yes (no questions) or --terminal.',
    }
  return out
}

export const HELP = `Madison: install and run it on your computer.

  ${COMMAND} [command] [options]

  (no command)         install Madison (the first time), start it, and open it in your browser, which asks
                       for the rest: your Zernio login, your company name and an Anthropic API key
  start                start Madison again, and open it
  stop                 stop Madison (your data stays)
  status               show what runs; exit code 0 when all of it is healthy
  claude-login         log in with your own Claude subscription, for the one person who runs Madison
  update               back up, get the newest release, and start it
  uninstall            stop Madison and remove its containers (your data stays: it says how to delete it)

  --dir <folder>       where Madison lives (default: ~/madison, or MADISON_DIR)
  --company <name>     your company's name, with --yes or --terminal (or MADISON_COMPANY_NAME)
  --no-open            do not open the browser
  --terminal           ask for the Claude login in the terminal; the browser asks for Zernio and the name
  --fresh              delete the data of Madison on this computer first: it says what goes, and you type delete
  --yes                ask nothing, and finish the set-up with no browser (for an agent or a script):
  --zernio-key-file <path>     the Zernio API key, from a file (or ZERNIO_API_KEY): Madison logs in with it, so you are the owner
  --claude-api-key-file <path> the Claude login, recommended: an Anthropic API key, from a file (or ANTHROPIC_API_KEY)
  --claude-token-file <path>   or the token of \`claude setup-token\`, for personal use by the one person who runs Madison,
                               from a file (or CLAUDE_CODE_OAUTH_TOKEN). With both, the API key wins.
  --provider <name>            optional: claude (the default), codex (OpenAI) or gemini (or MADISON_PROVIDER). With
                               codex or gemini everything runs there, with no Claude login: Codex needs
                               OPENAI_API_KEY or its own login; Gemini needs GEMINI_API_KEY or a key in the page.
  --openai-api-key-file <path> optional: an OpenAI API key, from a file (or OPENAI_API_KEY)
                               A subscription login (Claude or ChatGPT) is for one person; a team uses an API key.
  --brain-zip <path>           optional: import this zip of a brain (the Brain page's Export) into the company folder
  --brain-website <url>        optional: Madison builds the brain from this website in a chat; publish it there.
  --brand <name>               the brand of that website (default: --company)
  --starter-rules <choice>     optional: accept-all saves every suggested alert rule in Zernio, turned on;
                               skip saves none. The suggestions need a chosen ad account: run it again after.

A secret is never taken from the command line. You need Docker 28 or later, with Compose 2.26 or later, git and bash.
`
