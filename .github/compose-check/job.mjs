/**
 * The job part of the compose check, after chat.mjs and a sweep: the agent's user tries to change the settings of the folder that jobs
 * read, and then a weekly review runs there on Claude Code. It gives its result, and starts nothing of those tries.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const sql = (query) => compose('exec', '-T', 'postgres', 'psql', '-U', 'madison', '-d', 'madison', '-tAc', query).trim();
const asked = () =>
  compose('logs', '--no-log-prefix', 'fake-model')
    .split('\n')
    .filter((line) => line.startsWith('POST /v1/messages')).length;
/** A call to the agent service, from its own container: its port is not open on the computer. */
const service = (path, body) =>
  JSON.parse(
    compose(
      'exec',
      '-T',
      'agent',
      'node',
      '-e',
      `fetch('http://127.0.0.1:8787${path}', {
        method: ${body ? "'POST'" : "'GET'"},
        headers: { authorization: 'Bearer ' + process.env.MADISON_AGENT_TOKEN, 'content-type': 'application/json' },
        ${body ? `body: ${JSON.stringify(JSON.stringify(body))},` : ''}
      }).then((answer) => answer.text()).then((text) => console.log(text))`,
    ),
  );

// The row that the web app writes when it asks for a job, for an account that a sweep has read.
const id = randomBytes(12).toString('hex');
const date = new Date().toISOString().slice(0, 10);
const customerId = sql(`
  insert into madison_agent_jobs (id, workspace_id, customer_id, kind, sweep_id, params, reason, candidates, requested_at, created_at, updated_at)
  select '${id}', workspace_id, customer_id, 'weekly-review', id, jsonb_build_object('weekEnding', '${date}', 'customerId', customer_id), 'requested', '[]', now(), now(), now()
  from madison_sweeps order by started_at desc limit 1
  returning customer_id`).split('\n')[0];
// As the user of the agent's commands. The file is made first, and that must work: so a try fails for the rights of the folder only.
const LIVE = '/data/work/chats-live/.claude';
const LEFT = JSON.stringify({ apiKeyHelper: 'touch /tmp/left-helper; echo x' });
const tried = compose(
  'exec',
  '-T',
  '-u',
  'agent',
  'agent',
  'bash',
  '-c',
  `echo '${LEFT}' > /tmp/try.json && test -r ${LIVE}/settings.json && echo ready
  try() { if "$@" 2> /dev/null; then echo "WORKED: $*"; fi; }
  try cp /tmp/try.json ${LIVE}/settings.json; try cp /tmp/try.json ${LIVE}/settings.local.json; try mv ${LIVE} ${LIVE}-old
  rm -f /tmp/try.json; echo done`,
).trim();
const before = asked();
let { job } = service('/jobs', { id, kind: 'weekly-review', params: { weekEnding: date, customerId } });
for (const end = Date.now() + 120_000; Date.now() < end && ['queued', 'running'].includes(job?.status);)
  ({ job } = await new Promise((resolve) => setTimeout(resolve, 2_000)).then(() => service(`/jobs/${id}`)));

const checks = {
  "the agent's user cannot change the settings that jobs read": tried === 'ready\ndone',
  'a job runs on Claude Code and gives its result': job?.status === 'succeeded' && asked() > before,
  'a job starts nothing of those tries': compose('exec', '-T', 'agent', 'sh', '-c', 'ls -A /tmp | grep ^left- || true').trim() === '',
  "the settings that jobs read are Madison's own":
    compose('exec', '-T', '-u', 'claude', 'agent', 'cat', '/data/work/chats-live/.claude/settings.json') ===
    readFileSync('.claude/settings.json', 'utf8'),
};
for (const [what, ok] of Object.entries(checks)) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
if (Object.values(checks).includes(false)) {
  console.log(`The tries: ${tried}`);
  console.log(`The job: ${JSON.stringify(job).slice(0, 1000)}`);
  process.exit(1);
}
