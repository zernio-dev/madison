import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { REPO_ROOT } from '../src/config.ts'
import { Overlay } from '../src/overlay.ts'

/**
 * The company's own instructions (`CLAUDE.md`, `knowledge/`, `assets/`, `skills/`) are not in this repository: they are in the
 * company's own private repository. The tests of those files run only when `COMPANY_TEST_DIR` names a checkout of it. It is never guessed from `./company`: that is
 * where `scripts/setup` puts the example company, which these tests do not fit. The public tree and every other clone skip them.
 * It decides here, and not one of the files under test: a lost `knowledge/` must fail a test, not skip it.
 */
export const COMPANY_DIR = resolve(process.env.COMPANY_TEST_DIR || join(REPO_ROOT, 'company'))
export const OWN_FILES = Boolean(process.env.COMPANY_TEST_DIR)
export const ownFilesOnly = { skip: OWN_FILES ? false : 'COMPANY_TEST_DIR names no company folder: the public tree has none' }

/**
 * What the agent sees with the company folder: `defaults/` with the company files on top, built by the overlay itself in a
 * folder of its own. The agent's paths are in it (`CLAUDE.md`, `knowledge/`, `assets/`, `.claude/skills/`). Where there are no
 * company files this is the checkout, which has only `defaults/`.
 */
function mergedFolder(): string {
  if (!OWN_FILES) return REPO_ROOT
  const folder = mkdtempSync(join(tmpdir(), 'own-files-'))
  process.once('exit', () => rmSync(folder, { recursive: true, force: true }))
  const overlay = new Overlay({
    companyDir: COMPANY_DIR,
    split: true,
    defaultsDir: join(REPO_ROOT, 'defaults'),
    codeDir: REPO_ROOT,
    liveDir: join(folder, 'live'),
  })
  overlay.refresh()
  return overlay.liveDir
}
export const OWN_ROOT = mergedFolder()
