// What differs between installs. A self-hosted install (MADISON_AUTH=local) is the only one whose company folder a person
// names in the web app. The proposals feature and its switch are removed; a company folder may still hold the skill of it.

/** A self-hosted install (MADISON_AUTH=local): the only one whose company folder a person names in the web app. The same rule as
 * `installKind` of packages/core/madison/install-mode.ts, which the web app uses. */
export function selfHosted(env: Record<string, string | undefined> = process.env): boolean {
  return env.MADISON_AUTH === 'local'
}

/** Skills of removed features, which a company folder may still hold: the menus do not list them. */
const RETIRED_SKILLS: readonly string[] = ['campaign-proposals']

/** Whether the menus list this skill. */
export function skillOffered(name: string): boolean {
  return !RETIRED_SKILLS.includes(name)
}
