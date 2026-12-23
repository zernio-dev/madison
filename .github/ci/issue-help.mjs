// Helps with a new bug report (.github/ISSUE_TEMPLATE/bug_report.yml), run by issue-help.yml:
//   - the label `cloud` or `self-hosted`, from the answer to "Where does Madison run?"
//   - when a needed fact is missing: the label `needs info` and one comment. Only when the issue is opened, so never twice.
//   - when an edit adds the missing facts, the label `needs info` goes away
// The team gets the first label only, and bots are left alone.
//
// What the author wrote is only compared with the fixed answers of the form, or looked at for being empty. It chooses no name of a
// label and is in no comment. An error stops the run (github-bot.mjs).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HOUR, WEB, acts, caller, isTeam } from './github-bot.mjs';

export const NEEDS_INFO = 'needs info';
/** The answers to "Where does Madison run?" in the form, and the label of each. */
export const PLACES = new Map([
  ['Cloud', 'cloud'],
  ['Self-hosted: one-command install (npx @zernio/madison or install.sh)', 'self-hosted'],
  ['Self-hosted: Docker Compose (scripts/setup)', 'self-hosted'],
  ['Self-hosted: by hand with pnpm', 'self-hosted'],
  ['Self-hosted: another way', 'self-hosted'],
]);
/** The questions of the form that this script reads: the title of each in the form. */
export const QUESTIONS = { version: 'Version or commit', place: 'Where does Madison run?', steps: 'Steps to repeat it' };
// More issues of one person than this in an hour get no comment.
const MAX_ISSUES = 3;

const ASKS = {
  place: 'Where Madison runs: in the cloud, or self-hosted, and then how you installed it.',
  version: `The version or the commit. The [form](${WEB}/issues/new?template=bug_report.yml) says where you find it.`,
  steps: 'The steps to repeat the problem, one by one.',
};
export const hint = (missing) => `Thank you for the report. To look into it, we still need:

${missing.map((name) => `- ${ASKS[name]}`).join('\n')}

Edit the text of this issue and add it there. This page is public: do not paste keys, tokens or a \`.env\` file.`;

/** The answers of a form: GitHub writes each question as a heading `###`, then its answer. Of two with one name the first counts. */
export function answers(text) {
  const found = new Map();
  let lines = null;
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (line.startsWith('### ')) {
      const question = line.slice(4).trim();
      lines = [];
      if (!found.has(question)) found.set(question, lines);
    } else lines?.push(line);
  }
  return new Map([...found].map(([question, answer]) => [question, answer.join('\n').trim()]));
}

const NOTHING = new Set(['', 'no response', 'n a', 'na', 'none', 'no', 'unknown', 'idk', 'i dont know', 'i don t know', 'test', 'todo']);
const words = (text = '') =>
  text
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();

/** What the text of a bug report says: the label of its place, or null, and the needed facts that are missing. */
export function read(text) {
  const given = answers(text);
  const place = PLACES.get(given.get(QUESTIONS.place)) ?? null;
  const steps = words(given.get(QUESTIONS.steps));
  const missing = [];
  if (!place) missing.push('place');
  // The hosted Madison has one version at a time.
  if (place !== 'cloud' && NOTHING.has(words(given.get(QUESTIONS.version)))) missing.push('version');
  // "1. 2." has no step.
  if (NOTHING.has(steps) || !/\p{L}/u.test(steps)) missing.push('steps');
  return { place, missing };
}

/** Which labels to add and to take away, and what to ask for. `before` is the text before an edit, or null when it is not known. */
export function decide({ action, text, before, labels, team }) {
  const { place, missing } = read(text);
  const add = [];
  const remove = [];
  if (action === 'opened') {
    if (place && !labels.includes(place)) add.push(place);
    // The label also says that the comment is there: a run that starts again does not write it twice.
    const asks = !team && missing.length > 0 && !labels.includes(NEEDS_INFO);
    if (asks) add.push(NEEDS_INFO);
    return { add, remove, ask: asks ? missing : [] };
  }
  if (before === null) return { add, remove, ask: [] };
  const old = read(before);
  if (place && place !== old.place) {
    if (!labels.includes(place)) add.push(place);
    if (labels.includes(old.place)) remove.push(old.place);
  }
  // A person of the team can set this label too, to ask for more: it goes away only with an edit that adds a fact of the form.
  if (labels.includes(NEEDS_INFO) && old.missing.length > 0 && missing.length === 0) remove.push(NEEDS_INFO);
  return { add, remove, ask: [] };
}

/** Reads what `decide` needs, and does what it says. */
export async function run({ event, token, dry = true, fetch = globalThis.fetch, now = Date.now(), log }) {
  const { action } = event;
  const number = event.issue.number;
  if (!Number.isSafeInteger(number) || !['opened', 'edited'].includes(action)) throw new Error('Not an event of this script.');
  const nothing = { add: [], remove: [], ask: [] };
  if (event.sender.type === 'Bot') return nothing;
  const call = caller({ token, fetch, dry, log });

  // As it is now, not as it was at the event.
  const issue = await call(`/issues/${number}`);
  if (issue.pull_request || issue.state !== 'open' || issue.user.type === 'Bot') return nothing;
  const decision = decide({
    action,
    text: issue.body,
    before: event.changes?.body?.from ?? null,
    labels: issue.labels.map((label) => label.name ?? label),
    team: action === 'opened' && (await isTeam({ call, person: issue.user })),
  });
  if (decision.ask.length > 0) {
    const since = new Date(now - HOUR).toISOString();
    const own = await call(`/issues?state=all&per_page=100&since=${since}&creator=${encodeURIComponent(issue.user.login)}`);
    const lately = own.filter((other) => !other.pull_request && now - Date.parse(other.created_at) < HOUR);
    if (lately.length > MAX_ISSUES) decision.ask = [];
  }
  if (decision.add.length > 0) await call(`/issues/${number}/labels`, { method: 'POST', body: { labels: decision.add } });
  for (const label of decision.remove)
    // Somebody took it away in the meantime: that is what we want.
    await call(`/issues/${number}/labels/${encodeURIComponent(label)}`, { method: 'DELETE', gone: [404] });
  if (decision.ask.length > 0) await call(`/issues/${number}/comments`, { method: 'POST', body: { body: hint(decision.ask) } });
  return decision;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { add, remove, ask } = await run({
    event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    token: process.env.GITHUB_TOKEN,
    dry: !acts(process.env.ACTS),
  });
  // Only names of this file: nothing that a person wrote.
  console.log(
    `Decision: add ${add.join(', ') || 'none'}; take away ${remove.join(', ') || 'none'}; ask for ${ask.join(', ') || 'nothing'}.`,
  );
}
