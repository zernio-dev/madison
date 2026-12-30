/**
 * Writes the three Worker configs that `wrangler dev` runs in this suite, next to the real ones, from the real ones: the built app Worker
 * (apps/web/dist), the workspace Worker (infra/worker/wrangler.jsonc) and the scheduler Worker (apps/scheduler/wrangler.jsonc). What the
 * deploy sets (.github/workflows/cloud-deploy.yml) is set here with made-up values: the database behind each Hyperdrive binding, the vars
 * and the secrets. The rest is as in the cloud.
 *
 *   node e2e/cloud-chat/configs.mjs    # prints the path of each config, the app's first; its values come from the environment
 */
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import { parseJsonc } from '../../scripts/cloud/hyperdrive.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const pick = (...names) => Object.fromEntries(names.map((name) => [name, env(name)]));

// The runtime of the lock file can be some days older than a config's date, and refuses a date that it does not know yet.
const wrangler = createRequire(join(ROOT, 'apps/web/package.json')).resolve('wrangler/package.json');
const { compatibilityDate: newest } = createRequire(createRequire(wrangler).resolve('miniflare'))('workerd');

const DATABASES = { HYPERDRIVE: 'WEB_DATABASE_URL', HYPERDRIVE_STAFF: 'STAFF_DATABASE_URL' };

function local(config, vars, databases = DATABASES) {
  return {
    ...config,
    compatibility_date: config.compatibility_date > newest ? newest : config.compatibility_date,
    hyperdrive: config.hyperdrive.map((entry) => ({ ...entry, localConnectionString: env(databases[entry.binding]) })),
    // The key of the local S3 API of the bucket: the sandbox's mount reads through it what the app writes through its binding.
    r2_buckets: config.r2_buckets.map((bucket) => ({
      ...bucket,
      local_dev: {
        experimental_s3_credentials: { accessKeyId: env('R2_ACCESS_KEY_ID'), secretAccessKey: env('R2_SECRET_ACCESS_KEY') },
      },
    })),
    vars: { ...config.vars, ...vars },
  };
}

const built = globSync('apps/web/dist/**/wrangler.json', { cwd: ROOT });
if (built.length !== 1) throw new Error(`apps/web/dist has ${built.length} wrangler.json, not 1: run the cloud build first`);
const app = join(ROOT, dirname(built[0]), 'wrangler.e2e.json');
const appConfig = JSON.parse(readFileSync(join(ROOT, built[0]), 'utf8'));
// In front of the app, in this suite only: `POST /__e2e/run-job` runs a job in a workspace by the same call as the scheduler's Workflow,
// which no check starts here.
const appMain = `./${appConfig.main.replace(/^\.\//, '')}`;
writeFileSync(
  join(dirname(app), 'e2e-entry.js'),
  `import app from ${JSON.stringify(appMain)};
export * from ${JSON.stringify(appMain)};
export default {
  ...app,
  async fetch(request, env, ctx) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/__e2e/run-job') return app.fetch(request, env, ctx);
    const { workspaceId, jobId, prompt, schema } = await request.json();
    return Response.json(await env.WORKSPACE.getByName(workspaceId).runJob(workspaceId, jobId, prompt, schema));
  },
};
`,
);
writeFileSync(
  app,
  JSON.stringify(
    local(
      { ...appConfig, main: 'e2e-entry.js' },
      // The one person of the staff page (no-limits.spec.ts).
      {
        MADISON_STAFF_EMAILS: 'stella@example.org',
        ...pick(
          'BETTER_AUTH_URL',
          'BETTER_AUTH_SECRET',
          'GOOGLE_CLIENT_ID',
          'GOOGLE_CLIENT_SECRET',
          'TURNSTILE_SITE_KEY',
          'TURNSTILE_SECRET_KEY',
          'MADISON_SECRET_KEY',
          'MADISON_SIGN_IN',
          'ZERNIO_LOGIN_CLIENT_ID',
          'ZERNIO_LOGIN_CLIENT_SECRET',
        ),
      },
    ),
    null,
    2,
  ),
);

const workspace = join(ROOT, 'infra/worker/wrangler.e2e.json');
const { secrets, ...worker } = parseJsonc(readFileSync(join(ROOT, 'infra/worker/wrangler.jsonc'), 'utf8'));
writeFileSync(
  workspace,
  JSON.stringify(
    local(worker, {
      // Its secrets, as the config lists them: a new one that this suite does not set stops here by its name.
      ...pick(...secrets.required, 'ZERNIO_LOGIN_CLIENT_ID', 'ZERNIO_LOGIN_CLIENT_SECRET'),
      R2_ENDPOINT: `https://${env('ACCOUNT_ID')}.r2.cloudflarestorage.com`,
      AI_GATEWAY_ACCOUNT_ID: env('ACCOUNT_ID'),
    }),
    null,
    2,
  ),
);

// The scheduler makes Madison's alerts of an ad account that a person chose: the app only puts the order on the queue. Here its Worker does
// that, and no check: no cron fires in `wrangler dev`, and first-check.spec.ts writes the runs of the checks itself.
const scheduler = join(ROOT, 'apps/scheduler/wrangler.e2e.json');
writeFileSync(
  join(ROOT, 'apps/scheduler/worker/e2e-entry.ts'),
  `import scheduler, { AgentJobWorkflow } from './index';
export { AgentJobWorkflow };
export default {
  async queue(...call: Parameters<typeof scheduler.queue>): Promise<void> {
    const [batch] = call;
    const orders = batch.messages.filter(({ body }) => typeof body === 'object' && body !== null && 'make' in body);
    for (const message of batch.messages) if (!orders.includes(message)) message.ack();
    if (orders.length > 0) await scheduler.queue({ queue: batch.queue, messages: orders }, call[1], call[2]);
  },
};
`,
);
writeFileSync(
  scheduler,
  JSON.stringify(
    local(
      { ...parseJsonc(readFileSync(join(ROOT, 'apps/scheduler/wrangler.jsonc'), 'utf8')), main: './worker/e2e-entry.ts' },
      pick('MADISON_SECRET_KEY', 'ZERNIO_LOGIN_CLIENT_ID', 'ZERNIO_LOGIN_CLIENT_SECRET'),
      { ...DATABASES, HYPERDRIVE: 'SCHEDULER_DATABASE_URL' },
    ),
    null,
    2,
  ),
);
console.log(`${app}\n${workspace}\n${scheduler}`);
