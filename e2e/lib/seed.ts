import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { CUSTOMER, id, json, META_CUSTOMER, newId, quote, seedMonitoringRows, type SeedTarget } from './seed-rows';
import { ROOT, sql } from './stack';

export { CUSTOMER, META_CUSTOMER, type SeedTarget } from './seed-rows';

/** The id of the company in `company/madison.yaml` (`workspace.id`): the rows of the database carry it. */
function workspaceId(): string {
  const yaml = readFileSync(resolve(ROOT, 'company/madison.yaml'), 'utf8');
  const id = /^workspace:\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+id:\s*["']?([A-Za-z0-9_-]+)["']?[ \t]*(?:#[^\n]*)?\n/m.exec(yaml)?.[1];
  if (!id) throw new Error('company/madison.yaml has no workspace.id');
  return id;
}

const selfHosted = (): SeedTarget => ({ run: sql, workspace: workspaceId() });

/** The set-up of the workspace is finished, as "Open Madison" stores it: every page of the app opens. For a spec about another part of the app. */
export function seedSetupDone({ run, workspace }: SeedTarget = selfHosted()): void {
  run(
    `INSERT INTO madison_state (customer_id, created_at, updated_at, workspace_id) VALUES ('install:setup-done', now(), now(), ${quote(workspace)}) ON CONFLICT DO NOTHING`,
  );
}

/** Two hourly checks found no alert of Madison on this login of the Google ad account. For an account whose last look has ended. */
export function seedNoAlertsHere(login: string, { run, workspace }: SeedTarget = selfHosted()): void {
  const note = { state: 'asks', login, before: null, at: new Date().toISOString(), usual: true, byCheck: 'unknown' };
  run(
    `UPDATE madison_state SET pending_findings = pending_findings || ${json({ [CUSTOMER]: JSON.stringify(note) })} WHERE customer_id = 'install:login-rules' AND workspace_id = ${quote(workspace)}`,
  );
}

/** Madison knows this newest release, from a check a moment ago: so it asks GitHub nothing in the test. */
export function seedNewestRelease(newest: string, { run, workspace }: SeedTarget = selfHosted()): void {
  const map = json({ newest, checkedAt: new Date().toISOString() });
  run(
    `INSERT INTO madison_state (customer_id, pending_findings, created_at, updated_at, workspace_id) VALUES ('install:updates', ${map}, now(), now(), ${quote(workspace)}) ON CONFLICT (workspace_id, customer_id) DO UPDATE SET pending_findings = excluded.pending_findings`,
  );
}

/** Takes the end of the set-up away again, and says that the workspace was not in use: the set-up opens, whatever is in the database. */
export function unseedSetup({ run, workspace }: SeedTarget = selfHosted()): void {
  run(`DELETE FROM madison_state WHERE customer_id = 'install:setup-done' AND workspace_id = ${quote(workspace)}`);
  run(
    `INSERT INTO madison_state (customer_id, pending_findings, created_at, updated_at, workspace_id) VALUES ('install:setup-story', '{"gate":"closed"}', now(), now(), ${quote(workspace)}) ON CONFLICT (workspace_id, customer_id) DO UPDATE SET pending_findings = '{"gate":"closed"}'`,
  );
}

/** Made-up problems and a daily report for both ad accounts of the walk. */
export const seedMonitoring = (target: SeedTarget = selfHosted()): void => seedMonitoringRows(target);

/** Problems of seven checks on both ad accounts, more than the page loads at once (100). `clearProblems` takes them away. */
export function seedManyProblems({ run, workspace }: SeedTarget = selfHosted()): void {
  const checks = ['spend-pace', 'zero-delivery', 'cpc-drift', 'budget-limited', 'off-brand', 'keyword-waste', 'frequency'];
  run(
    `INSERT INTO madison_findings (id, customer_id, key, check_key, lifecycle, title, scope, severity, state, first_seen_at, last_seen_at, occurrences, evidence, created_at, updated_at, workspace_id)
     SELECT substr(md5('many-' || n), 1, 24), CASE WHEN n % 5 = 0 THEN ${quote(META_CUSTOMER)} ELSE ${quote(CUSTOMER)} END, 'many:' || n,
       (ARRAY[${checks.map(quote).join(', ')}])[1 + floor(sqrt(n))::int % 7], 'condition', 'Example problem ' || n,
       json_build_object('campaignId', '9' || n, 'campaignName', 'Example Campaign ' || n)::jsonb,
       CASE WHEN n % 10 = 0 THEN 'critical' WHEN n % 3 = 0 THEN 'info' ELSE 'warn' END, 'open',
       now() - (n || ' hours')::interval, now(), 1, '{}'::jsonb, now(), now(), ${quote(workspace)}
     FROM generate_series(1, 130) AS n`,
  );
}

/** Takes the made-up problems away but for those of `keep`, a check. */
export function clearProblems({ keep = '' }: { keep?: string } = {}, { run }: SeedTarget = selfHosted()): void {
  run(`DELETE FROM madison_findings WHERE check_key <> ${quote(keep)}`);
}

/** A change of a budget with a long text, and when each problem of Google was found, for the lists Changes and History. */
export function seedChangeAndHistory({ run, workspace }: SeedTarget = selfHosted()): void {
  const change = {
    operation: 'UPDATE',
    resourceType: 'CAMPAIGN_BUDGET',
    resourceName: null,
    client: 'GOOGLE_ADS_WEB_CLIENT',
    report: {
      key: 'example',
      lines: ['Daily budget increased from 60.00 to 80.00 for the example sale of the week', 'Start: today'],
      campaignName: 'Example Shopping',
      adGroupName: 'Example Helmets',
    },
  };
  run(
    `INSERT INTO madison_events (id, customer_id, type, at, severity, campaign_id, actor, details, created_at, updated_at, workspace_id) VALUES (${id('event-budget-change')}, ${quote(CUSTOMER)}, 'change', now() - interval '3 hours', 'warn', '7002', 'marketing.team@example.com', ${json({ change })}, now(), now(), ${quote(workspace)})`,
  );
  run(
    `INSERT INTO madison_events (id, customer_id, type, at, severity, campaign_id, finding_id, actor, created_at, updated_at, workspace_id)
     SELECT substr(md5('opened-' || id), 1, 24), customer_id, 'opened', first_seen_at, severity, scope->>'campaignId', id, 'madison', now(), now(), workspace_id
     FROM madison_findings WHERE customer_id = ${quote(CUSTOMER)} AND workspace_id = ${quote(workspace)} AND scope->>'campaignId' LIKE '70%'`,
  );
}

const QUESTION = 'How did Example Brand Search do last week?';
const ANSWER = `Example Brand Search had a good week, but the click price rose on Tuesday evening.

| | Last week | The week before | Change |
|---|---|---|---|
| Spend | $1,180 | $1,120 | +5% |
| Clicks | 2,310 | 2,450 | -6% |
| Conversions | 96 | 91 | +5% |
| Cost per conversion | $12.29 | $12.31 | 0% |

**Cause:** a new competitor bids on the brand name since Tuesday 18:00, so clicks cost 3.1 times the usual price in the evening.

**Do:** lower the evening bids on the brand name by 15%, and check the competitor in the auction report on Thursday.`;

/** The title of the made-up conversation: the question. */
export const CHAT_TITLE = QUESTION;

/** A finished run of the company-brain skill (defaults/skills/company-brain/SKILL.md) for the made-up company of the walk. */
export const BRAIN_CHAT = {
  question: '/company-brain',
  answer: `I wrote the brain of Example Co from your answers and seven pages of example.com. Publish the staged changes once: they become one commit in the company folder.

| File | What it says now | Open questions |
|---|---|---|
| \`CLAUDE.md\` | Example Co sells bike repairs and city bikes in Springfield | 0 |
| \`knowledge/business/company.md\` | What it sells, its sites, how it sells | 1 |
| \`knowledge/business/products-and-pricing.md\` | Two products, prices read on the pricing page | 0 |
| \`knowledge/products/repairs.md\` | The repair service, its pages and limits | 1 |
| \`knowledge/business/icp.md\` | Commuters and families within 20 km | 1 |
| \`knowledge/business/goals-and-targets.md\` | No target yet | 2 |
| \`knowledge/business/brand-voice.md\` | Plain, warm, no jargon, with examples from the site | 0 |

**Open questions that matter most:**
1. What is the target cost per booked repair?
2. What may the ads spend each month?
3. Who approves a new campaign?`,
};

/**
 * One made-up conversation: a short staff question and Madison's answer with a small table (or `question` and `answer`). The session is made by the app
 * (`POST /api/chat/sessions`, so that madison-agentd knows it and the stream stays live); this puts its stored events in the database as the
 * chat reads them, and no agent runs. Pass the id of the session.
 */
export function seedChat(session: string, { question, answer } = { question: QUESTION, answer: ANSWER }): void {
  const workspace = quote(workspaceId());
  const event = (seq: number, type: string, payload: Record<string, unknown>) =>
    `(${id(`chat-event-${session}-${seq}`)}, ${quote(session)}, ${seq}, ${quote(type)}, ${json(payload)}, now() - interval '${10 - seq} minutes', now(), ${workspace})`;
  sql(
    `INSERT INTO madison_chat_events (id, session_id, seq, type, payload, ts, created_at, workspace_id) VALUES ${[
      event(1, 'user.message', { messageId: newId(`chat-question-${session}`), text: question }),
      event(2, 'assistant.message', { messageId: newId(`chat-answer-${session}`), content: [{ type: 'text', text: answer }] }),
      event(3, 'turn.completed', { status: 'success', durationMs: 14_000 }),
    ].join(', ')}`,
  );
  sql(`UPDATE madison_chat_sessions SET last_seq = 3 WHERE id = ${quote(session)} AND workspace_id = ${workspace}`);
}

/** A made-up report of a chat. Gives its id, for its page. */
export function seedReport(session: string): string {
  const report = newId(`chat-report-${session}`);
  const text = 'Example Brand Search paid 18% more per click than in the week before. Example Retargeting stayed the same.';
  sql(`INSERT INTO madison_chat_reports (id, session_id, title, summary, blocks, created_by_email, workspace_id)
    VALUES (${quote(report)}, ${quote(session)}, 'Click price of the last 7 days', 'One campaign pays more per click.', ${json([{ type: 'markdown', text }])}, 'person@example.com', ${quote(workspaceId())})`);
  return report;
}

/**
 * Marks Zernio rules as Madison's own checks (id -> the check it stands for), as the adoption of an account's rules stores them
 * (`madison_own_rules`). The Rules page then shows them in "Madison's checks", and not in the list of the person's rules.
 */
export function seedOwnChecks(checks: Record<string, string>, customer = CUSTOMER, { run, workspace }: SeedTarget = selfHosted()): void {
  run(`INSERT INTO madison_own_rules (customer_id, rule_checks, created_at, updated_at, workspace_id) VALUES (${quote(customer)}, ${json(checks)}, now(), now(), ${quote(workspace)})
    ON CONFLICT (workspace_id, customer_id) DO UPDATE SET rule_checks = madison_own_rules.rule_checks || EXCLUDED.rule_checks, updated_at = now()`);
}

/**
 * The last checks of an ad account, as just now: every one ran, or the hourly ones failed. They are the newest runs until
 * `clearSeededChecks` takes them away.
 */
export function seedChecks(end: 'ran' | 'failed', customer: string, { run, workspace }: SeedTarget = selfHosted()): void {
  const checks = Object.fromEntries(
    [
      ...['spend-pace', 'zero-delivery', 'status-flip', 'cpc-blowout', 'cpc-drift', 'conversion-health', 'budget-limited', 'frequency'],
      ...['search-term-waste', 'keyword-waste', 'negative-conflict', 'off-brand', 'term-cpc-outlier', 'user-rule'],
    ].map((check) => [check, 'ran']),
  );
  const summary = json({ checks, sources: {}, counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 0 } });
  for (const kind of end === 'ran' ? ['hourly', 'daily', 'weekly'] : ['hourly'])
    run(
      `INSERT INTO madison_sweeps (id, kind, trigger, customer_id, started_at, finished_at, status, summary, error, created_at, updated_at, workspace_id) VALUES (${id(`seeded-check-${end}-${kind}-${customer}`)}, ${quote(kind)}, 'cron', ${quote(customer)}, now(), now(), ${end === 'ran' ? `'ok', ${summary}, NULL` : `'failed', NULL, 'The check did not run.'`}, now(), now(), ${quote(workspace)})`,
    );
}

/** Takes the runs of `seedChecks` away. */
export function clearSeededChecks({ run }: SeedTarget = selfHosted()): void {
  const ids = [CUSTOMER, META_CUSTOMER].flatMap((customer) =>
    ['ran-hourly', 'ran-daily', 'ran-weekly', 'failed-hourly'].map((name) => id(`seeded-check-${name}-${customer}`)),
  );
  run(`DELETE FROM madison_sweeps WHERE id IN (${ids.join(', ')})`);
}

/**
 * Stored errors as an older Madison wrote them, with raw text in each: a sweep that failed on a query, the job it asked for, the line of
 * the Changes tab, and a routine whose last run failed. New rows hold a plain text; these say what the page does with an old one.
 */
export function seedOldErrors(raw: { sweep: string; job: string; routine: string }, { run, workspace }: SeedTarget = selfHosted()): void {
  const at = (minutes: number) => `now() - interval '${minutes} minutes'`;
  const ws = quote(workspace);
  const sweep = id('sweep-with-an-old-error');
  run(
    `INSERT INTO madison_sweeps (id, kind, trigger, customer_id, started_at, finished_at, status, error, created_at, updated_at, workspace_id) VALUES (${sweep}, 'hourly', 'cron', ${quote(CUSTOMER)}, ${at(6)}, ${at(5)}, 'failed', ${quote(raw.sweep)}, now(), now(), ${ws})`,
  );
  run(
    `INSERT INTO madison_events (id, customer_id, type, at, severity, actor, details, sweep_id, created_at, updated_at, workspace_id) VALUES (${id('event-with-an-old-error')}, ${quote(CUSTOMER)}, 'run-failed', ${at(5)}, 'warn', 'madison', ${json({ run: { kind: 'hourly', status: 'failed', error: raw.sweep } })}, ${sweep}, now(), now(), ${ws})`,
  );
  run(
    `INSERT INTO madison_agent_jobs (id, customer_id, kind, sweep_id, params, reason, candidates, status, requested_at, finished_at, outcome, created_at, updated_at, workspace_id) VALUES (${id('job-with-an-old-error')}, ${quote(CUSTOMER)}, 'hourly-triage', ${sweep}, '{}'::jsonb, 'opened', '[]'::jsonb, 'failed', ${at(5)}, ${at(4)}, ${json({ stored: 0, items: 0, skipped: 0, error: raw.job })}, now(), now(), ${ws})`,
  );
  run(
    `INSERT INTO madison_chat_routines (id, name, prompt, user_email, schedule, last_run_at, last_error, next_run_at, created_at, updated_at, workspace_id) VALUES (${id('routine-with-an-old-error')}, 'Example morning check', 'Say how the ads did yesterday.', 'local-owner', ${json({ every: 'day', hour: 9, timeZone: 'UTC' })}, ${at(60)}, ${quote(raw.routine)}, now() + interval '1 day', now(), now(), ${ws})`,
  );
}

/** Puts these events in a chat that the app made, in this order, as an older Madison stored them. */
export function seedChatEvents(session: string, events: [type: string, payload: Record<string, unknown>][]): void {
  const workspace = quote(workspaceId());
  const rows = events.map(
    ([type, payload], index) =>
      `(${id(`chat-event-${session}-${index + 1}`)}, ${quote(session)}, ${index + 1}, ${quote(type)}, ${json(payload)}, now() - interval '${events.length - index} minutes', now(), ${workspace})`,
  );
  sql(`INSERT INTO madison_chat_events (id, session_id, seq, type, payload, ts, created_at, workspace_id) VALUES ${rows.join(', ')}`);
  sql(`UPDATE madison_chat_sessions SET last_seq = ${events.length} WHERE id = ${quote(session)} AND workspace_id = ${workspace}`);
}
