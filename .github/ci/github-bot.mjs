// What the two workflows that answer people from outside the team share (pull-request-rules.mjs and issue-help.mjs).
//
// What a person wrote is data: it is never printed, put in a comment or given to a shell. Any answer of GitHub that is not
// expected stops the run before it changes something more.
//
// DRY BY DEFAULT: a run changes something only when the repository variable MADISON_CONTRIBUTOR_BOT is exactly `true`. Without it the
// run reads and decides the same, and its log says what it would do.

export const REPOSITORY = 'zernio-dev/madison';
export const WEB = `https://github.com/${REPOSITORY}`;
/** The name that GitHub gives to what a workflow does with its own token. */
export const BOT = 'github-actions[bot]';
export const HOUR = 60 * 60 * 1000;

/** Whether a run changes something, from the repository variable. */
export const acts = (variable) => variable === 'true';

/**
 * Asks GitHub's API about this repository, and no other. `gone` has the statuses that mean "not there": they answer null.
 * With `dry`, a change is only written in the log: its path and body have numbers and texts of these scripts, nothing of a person.
 */
export const caller =
  ({ token, fetch, dry, log = console.log }) =>
  async (path, { method = 'GET', body, gone = [] } = {}) => {
    if (dry && method !== 'GET') {
      log(`Dry run, not done: ${method} ${path} ${JSON.stringify(body ?? {})}`);
      return null;
    }
    const response = await fetch(`https://api.github.com/repos/${REPOSITORY}${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
      body: body && JSON.stringify(body),
      // An issue that moved to another repository answers with a redirect.
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });
    if (gone.includes(response.status)) return null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to a ${method}. Nothing more was done.`);
    return response.json();
  };

/** The team is who can write in this repository, as GitHub says it; never what a text says. */
export async function isTeam({ call, person }) {
  const { permission } = await call(`/collaborators/${encodeURIComponent(person.login)}/permission`);
  if (typeof permission !== 'string') throw new Error('GitHub did not say the rights of the author.');
  return ['admin', 'maintain', 'write'].includes(permission);
}
