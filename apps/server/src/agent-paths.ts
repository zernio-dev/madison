// The rules of the agent's folder that has two roots: the company's files over Madison's `defaults/` (overlay.ts). Text rules only, with no
// import, so that the sandbox of the cloud (infra/sandbox/agent-folder.mts) and the workspace Worker use the same ones.

/** What the agent may edit and staff publish, in the agent's paths. */
export const AGENT_PATHS = ['CLAUDE.md', 'knowledge', 'assets', '.claude/skills'] as const
/** The same four in `defaults/` and in a company folder. */
export const BRAIN_PATHS = ['CLAUDE.md', 'knowledge', 'assets', 'skills'] as const
const under = (path: string, spec: string): boolean => path === spec || path.startsWith(`${spec}/`)

/** A path of `defaults/` or a company folder as the agent sees it; null for anything that is not the agent's (madison.yaml, deploy/). */
export function brainToAgent(path: string): string | null {
  if (under(path, 'skills')) return `.claude/${path}`
  return BRAIN_PATHS.some((spec) => under(path, spec)) ? path : null
}

/** The reverse: where an agent path lives in a company folder; null when it has no place there. */
export function agentToBrain(path: string): string | null {
  if (under(path, '.claude/skills')) return path.slice('.claude/'.length)
  return AGENT_PATHS.some((spec) => under(path, spec)) ? path : null
}

/** The defaults that show under the company's files: not the ones a company file replaces, also by being a folder where the default is a file, or the other way round. */
export function visibleDefaults(company: Iterable<string>, defaults: Iterable<string>): string[] {
  const files = new Set(company)
  const folders = new Set<string>()
  for (const path of files) for (const folder of parents(path)) folders.add(folder)
  return [...defaults].filter((path) => !files.has(path) && !folders.has(path) && !parents(path).some((folder) => files.has(folder)))
}

/**
 * A name git acts on inside a worktree, at any depth: a nested repository, a submodule list, attributes (they can hide
 * a diff or convert content) and ignore rules (they hide files from what is staged). No agent may create one.
 */
export const GIT_CONTROL_NAME = /^\.git(?:attributes|ignore|modules)?$/i
export const isGitControlPath = (path: string): boolean => path.split('/').some((part) => GIT_CONTROL_NAME.test(part))

/** `a/b/c.md` → `a/b`, `a`. */
export function parents(path: string): string[] {
  const out: string[] = []
  for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) out.push(path.slice(0, at))
  return out
}
