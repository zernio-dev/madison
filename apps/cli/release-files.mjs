// Runs before npm packs this package (`prepack`): writes the SHA-256 of each file that an install takes from this release, so that the
// launcher can check what it downloads. From the commit and not from the folder, as GitHub makes the archive of the tag.

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { INSTALL_PATHS, contents } from './src/archive.mjs'

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim()
const archive = execFileSync('git', ['archive', '--format=tar.gz', '--prefix=madison/', 'HEAD', '--', ...INSTALL_PATHS], {
  cwd: root,
  maxBuffer: 256 * 1024 * 1024,
})
writeFileSync(new URL('src/release-files.json', import.meta.url), `${JSON.stringify(contents(archive), null, 2)}\n`)
