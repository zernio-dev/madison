// The command that runs this program again, for the texts that tell a person what to do next. `npx @zernio/madison` installs no
// `madison` command, so a text never names one.
import { fileURLToPath } from 'node:url'

/** One word for a shell. */
export const quoted = (word) => (/^[\w./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

/** `bin`: the path of bin.mjs. In a `node_modules` folder it is the published package, else a copy of the repository. */
export function commandOf(bin) {
  if (/[\\/]node_modules[\\/]/.test(bin)) return 'npx @zernio/madison'
  return `node ${quoted(bin)}`
}

export const COMMAND = commandOf(fileURLToPath(new URL('../bin.mjs', import.meta.url)))
