// The rules for a pull request from outside the team (CONTRIBUTING.md, "What we take"), run by pull-request-rules.yml:
//   - its text names an open issue of this repository with the label `bug`, or its author is in .github/approved-contributors.txt
//   - its author has at most three open pull requests, with this one
// One that breaks a rule gets a comment and is closed. It opens again when its author edits it and the rules are met.
// The same comment is not written twice on one pull request. Bots are left alone.
//
// What the author wrote is only searched for issue numbers. An error never closes a pull request (github-bot.mjs).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BOT, HOUR, WEB, acts, caller, isTeam } from './github-bot.mjs';

const MAX_OPEN = 3;
// So many closed pull requests of one person in an hour: the person knows the rules, and gets no more comments.
const MAX_CLOSED = 5;
// So many issues of one text are read, and no more.
const MAX_ISSUES = 5;

/** The issues of this repository that a text names: #12, zernio-dev/madison#12 or the link. A comment of the template does not count. */
export function issueNumbers(text) {
  const shown = (text ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const names = shown.matchAll(
    /(?:https:\/\/github\.com\/zernio-dev\/madison\/issues\/|(?<![\w./-])(?:zernio-dev\/madison)?#)(\d{1,9})(?!\w)/gi,
  );
  return [...new Set([...names].map((match) => Number(match[1])))].slice(0, MAX_ISSUES);
}

/** The logins of the list, in lower case. */
export const approvedLogins = (list) =>
  list
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim().toLowerCase())
    .filter(Boolean);

const isOpenBug = (issue) =>
  issue.state === 'open' && !issue.pull_request && issue.labels.some((label) => (label.name ?? label).toLowerCase() === 'bug');

/**
 * What to do with a pull request: `leave`, `close` (with the broken rule) or `reopen`.
 * @param {{
 *   action: string, number: number, state: string,
 *   exempt: boolean,            the author is of the team
 *   byAuthor: boolean,          the author did this action, not another person
 *   closedHere: boolean,        it is closed, and this workflow closed it
 *   approved: boolean,          the author is in the list
 *   issues: object[],           the issues that the text names, as GitHub gives them
 *   openNumbers: number[],      the open pull requests of the author
 * }} facts
 */
export function decide({ action, number, state, exempt, byAuthor, closedHere, approved, issues, openNumbers }) {
  const leave = { step: 'leave' };
  if (exempt) return leave;
  if (action === 'edited' ? !closedHere : state !== 'open') return leave;
  // Another person can open it again only with rights in this repository: a maintainer decided it.
  if (action === 'reopened' && !byAuthor) return leave;
  // Of some that are opened at the same time, the later ones are over the limit. One that opens again comes after all the others.
  const before = openNumbers.filter((other) => (action === 'opened' ? other < number : other !== number));
  const broken = !approved && !issues.some(isOpenBug) ? 'bug' : before.length >= MAX_OPEN ? 'limit' : null;
  if (action === 'edited') return broken ? leave : { step: 'reopen' };
  return broken ? { step: 'close', broken } : leave;
}

const RULES = `The rules are in [CONTRIBUTING.md](${WEB}/blob/main/CONTRIBUTING.md#what-we-take).`;
export const COMMENTS = {
  bug: `Thank you for your work on Madison. A pull request from outside the team is for the fix of a bug, and its text must name an open issue of this repository with the label \`bug\`. I found none in this text, so I closed this pull request for now. The first five issue numbers in the text count.

**To open it again, edit its text and add the number of the issue, for example \`Fixes #123\`: it then opens by itself.** If it does not, open a new one.

- **It fixes a bug that has no issue yet:** [report the bug](${WEB}/issues/new/choose) first.
- **It is an idea or a new feature:** start a discussion in [Ideas](${WEB}/discussions/categories/ideas), so that we can agree on it first.

${RULES}`,
  limit: `Thank you for your work on Madison. You have ${MAX_OPEN} other open pull requests, and that is the most that one person can have open at the same time. So I closed this one for now.

**To open it again, wait until one of the others is closed and then edit the text of this one: it then opens by itself.** If it does not, open a new one.

${RULES}`,
};

/** Reads what `decide` needs, and does what it says. */
export async function run({ event, token, list, dry = true, fetch = globalThis.fetch, now = Date.now(), log }) {
  const { action } = event;
  const number = event.pull_request.number;
  if (!Number.isSafeInteger(number) || !['opened', 'reopened', 'edited'].includes(action)) throw new Error('Not an event of these rules.');

  const call = caller({ token, fetch, dry, log });
  // As it is now, not as it was at the event. GitHub gives a pull request here as an issue, with who closed it.
  const pr = await call(`/issues/${number}`);
  const { user: author, state } = pr;
  const leave = { step: 'leave' };
  if (author.type === 'Bot' || event.sender.type === 'Bot') return leave;
  // Most edits end here, after one read: many of them must not use up the calls that this repository has in an hour.
  const closedHere = state === 'closed' && pr.closed_by?.login === BOT;
  if (action === 'edited' ? !closedHere : state !== 'open') return leave;

  const approved = approvedLogins(list).includes(author.login.toLowerCase());
  const issues = [];
  for (const issue of issueNumbers(pr.body)) {
    const found = await call(`/issues/${issue}`, { gone: [301, 404, 410] });
    if (found) issues.push(found);
    if (issues.some(isOpenBug)) break;
  }
  if (action === 'edited' && !approved && !issues.some(isOpenBug)) return leave;

  const openNumbers = async () => {
    const numbers = [];
    for (let page = 1; ; page++) {
      const some = await call(`/pulls?state=open&per_page=100&page=${page}`);
      numbers.push(...some.filter((other) => other.user?.id === author.id).map((other) => other.number));
      if (some.length < 100) return numbers;
    }
  };
  const close = async (broken) => {
    const body = COMMENTS[broken];
    const said = await call(`/issues/${number}/comments?per_page=100`);
    const closed = await call('/pulls?state=closed&sort=created&direction=desc&per_page=100');
    const lately = closed.filter((other) => other.user?.id === author.id && now - Date.parse(other.created_at) < HOUR);
    const knows = lately.length >= MAX_CLOSED || said.some((comment) => comment.user?.login === BOT && comment.body === body);
    // The reason comes first: a pull request is never closed before its author has it.
    if (!knows) await call(`/issues/${number}/comments`, { method: 'POST', body: { body } });
    await call(`/pulls/${number}`, { method: 'PATCH', body: { state: 'closed' } });
    return { step: 'close', broken };
  };

  const decision = decide({
    action,
    number,
    state,
    exempt: await isTeam({ call, person: author }),
    byAuthor: event.sender.id === author.id,
    closedHere,
    approved,
    issues,
    openNumbers: await openNumbers(),
  });
  if (decision.step === 'close') return close(decision.broken);
  if (decision.step === 'reopen') {
    await call(`/pulls/${number}`, { method: 'PATCH', body: { state: 'open' } });
    // Others may have opened again in the same moment.
    const others = (await openNumbers()).filter((other) => other !== number);
    if (others.length >= MAX_OPEN) return close('limit');
  }
  return decision;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const decision = await run({
    event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    token: process.env.GITHUB_TOKEN,
    dry: !acts(process.env.ACTS),
    list: readFileSync(new URL('../approved-contributors.txt', import.meta.url), 'utf8'),
  });
  console.log(`Decision: ${decision.step}${decision.broken ? ` (${decision.broken})` : ''}`);
}
