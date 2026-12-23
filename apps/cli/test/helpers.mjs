import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const REPO = join(import.meta.dirname, '..', '..', '..')
/** The release that the compose.yaml of this repository starts. */
export const VERSION = /MADISON_VERSION:-([\d.]+)\}/.exec(readFileSync(join(REPO, 'compose.yaml'), 'utf8'))[1]
/** A release after it. */
export const NEWER = VERSION.replace(/^(\d+)\.(\d+)\..*$/, (_, major, minor) => `${major}.${Number(minor) + 1}.0`)

/** A folder that the test removes at its end. */
export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'madison cli '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A release archive, as GitHub makes it: one top folder `madison-<version>`, with `files` in it (path -> text, or a function that fills the folder). */
export function makeArchive(root, { top = 'madison-0.1.0', files = {}, fromRepo = true, extra = () => {} } = {}) {
  const work = join(root, 'archive-work')
  const folder = join(work, top)
  mkdirSync(folder, { recursive: true })
  if (fromRepo)
    for (const path of [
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
      'docs/user',
      'examples/company',
      'defaults',
    ])
      cpSync(join(REPO, path), join(folder, path), { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
  extra(folder)
  const file = join(root, 'release.tar.gz')
  execFileSync('tar', ['-czf', file, '-C', work, top])
  return file
}

/**
 * A `docker` that answers like a working one, and writes each call to `calls` and the secrets that it could see to `envs`.
 * `info`/`compose`: its answers. `down`: the names of services that are not there.
 */
export function fakeDocker(root, { info = 0, compose = '2.29.1', engine = '28.0.1', down = [] } = {}) {
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const rows = ['postgres', 'scheduler', 'web', 'agent', 'claude-code']
    .filter((name) => !down.includes(name))
    .map((name) => {
      const state = name === 'claude-code' ? 'exited' : 'running'
      const health = name === 'claude-code' ? '' : 'healthy'
      const publishers = name === 'web' ? '[{"URL":"127.0.0.1","TargetPort":3000,"PublishedPort":3456,"Protocol":"tcp"}]' : '[]'
      return JSON.stringify({ Service: name, State: state, Health: health, Publishers: JSON.parse(publishers) })
    })
  const script = `#!/bin/sh
echo "$*" >> '${root}/calls'
echo "tok=\${CLAUDE_CODE_OAUTH_TOKEN:-none} key=\${ZERNIO_API_KEY:-none} api=\${ANTHROPIC_API_KEY:-none}" >> '${root}/envs'
case "$1" in
  info) exit ${info} ;;
  version) echo '${engine}' ;;
  volume) echo other_postgres ;;
  compose)
    case "$2" in
      version) echo ${compose} ;;
      ps)
        for last in "$@"; do :; done
        if [ "$last" = web ]; then cat '${root}/ps-web'; else cat '${root}/ps-all'; fi ;;
    esac ;;
esac
exit 0
`
  writeFileSync(join(bin, 'docker'), script)
  chmodSync(join(bin, 'docker'), 0o755)
  writeFileSync(join(root, 'ps-all'), rows.join('\n') + '\n')
  writeFileSync(join(root, 'ps-web'), rows.filter((r) => r.includes('"web"')).join('\n') + '\n')
  return bin
}

/** A program that fails, in front of the real one: `git` that is not there. */
export function brokenProgram(root, name) {
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n')
  chmodSync(join(bin, name), 0o755)
}
