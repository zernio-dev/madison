import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACCESS_LEVELS, hasRight, type Right, ROLE_OF_LEVEL } from '@madison/core/madison/members/levels';

/**
 * What each route that changes something asks of the person, method by method. A new one that asks for nothing fails here. Then each access
 * level is tried against each route that asks for a right: with too low a level, the answer is a 403 and the handler does nothing.
 */

const h = vi.hoisted(() => ({ role: null as string | null }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/madison/setup/setup-gate', () => ({ isAppOpen: async () => true }));
vi.mock('@madison/core/madison/workspaces', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/db/client', async (original) => ({
  ...(await original<object>()),
  withWorkspace: (_workspaceId: string, run: (db: object) => unknown) => run({}),
}));
vi.mock('@madison/core/madison/members/members', async (original) => ({
  ...(await original<object>()),
  roleOf: async () => h.role,
  memberHasRight: async (_db: object, _workspaceId: string, _who: object, right: Right) => hasRight(h.role, right),
}));
vi.mock('@madison/core/madison/brain/store', async (original) => ({ ...(await original<object>()), hasCloudBrainStore: () => true }));
vi.mock('@/libs/auth', async (original) => ({
  ...(await original<typeof import('@/libs/auth')>()),
  requireStaffApi: async () => ({ userId: 'u1', email: 'ana@example.org', name: 'Ana', image: null, workspaceId: 'w1' }),
}));

const API = join(__dirname, '../../../app/api');
const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Method = (typeof METHODS)[number];
type Handler = (request: Request, context: unknown) => Promise<Response>;

/** The guards, and who passes each. A guard of the owner is also the guard of the set-up and of the settings. */
const GUARDS: [RegExp, 'chat' | 'approve' | 'owner' | 'owner, by the service' | 'machine'][] = [
  [/requireRight\('chat'\)/, 'chat'],
  [/requireRight\('approve'\)|requireApproval\(/, 'approve'],
  // Each asks for the right to chat itself (libs/setup/require-setup-api.ts), and for the owner when files go away.
  [/require(BrainTransferChange|StagedBrainDecision)\(/, 'chat'],
  [/require(Setup|Settings|Owner|Onboarding|AppKeys|McpServers)Change\(|requireBrainDelete\(/, 'owner'],
  // The service asks who the owner is, in the transaction of the change (members-isolation.test.ts, workspace-exit.test.ts).
  [/(members|delete)Caller\(/, 'owner, by the service'],
  [/requireBearerSecret\(/, 'machine'],
  // The signed requests of Zernio's admin. The route's own test tries each wrong signature.
  [/isSigned\(/, 'machine'],
];
/** Before a person is in a workspace there is no level: the login, and the two answers to an invite. */
const NO_LEVEL = ['auth/[...all]', 'join', 'join/own'];

const routes = readdirSync(API, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(sep).join('/'))
  .filter((file) => file.endsWith('/route.ts'))
  .map((file) => file.slice(0, -'/route.ts'.length))
  .filter((route) => !NO_LEVEL.includes(route))
  .sort();

/** The text of one handler: from its export to the next one. */
const handlers = routes.flatMap((route) => {
  const text = readFileSync(join(API, route, 'route.ts'), 'utf8');
  return METHODS.flatMap((method) => {
    const start = text.search(new RegExp(`export (const|async function|function) ${method}\\b`));
    if (start < 0) return [];
    const next = text.slice(start + 1).search(/\nexport /);
    const own = next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
    return [{ route, method, asks: GUARDS.filter(([guard]) => guard.test(own)).map(([, who]) => who) }];
  });
});
const asksFor = (right: Right) => handlers.filter(({ asks }) => asks[0] === right).map(({ route, method }) => `${method} ${route}`);

beforeEach(() => {
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', 'google');
});
afterEach(() => vi.unstubAllEnvs());

it('each handler that changes something has one guard', () => {
  expect(handlers.length).toBeGreaterThan(70);
  expect(handlers.filter(({ asks }) => asks.length !== 1).map(({ route, method }) => `${method} ${route}`)).toEqual([]);
});

it('a decision on an ad change asks for the right to approve', () => {
  expect(asksFor('approve')).toEqual([
    'POST ad-changes/[changeId]',
    'POST ad-changes/[changeId]/dismiss',
    'POST ad-changes/confirmations',
    'POST ad-changes/stop',
    'POST rules/[id]/approvals/[approvalId]',
    'POST rules/changes/[changeId]/undo',
  ]);
});

const ID = 'a'.repeat(24);
const params = { id: ID, changeId: ID, approvalId: ID, userId: 'u2', name: 'x', messageId: ID, index: '0' };
async function ask(route: string, method: Method): Promise<Response> {
  const handler = ((await import(join(API, route, 'route.ts'))) as Record<Method, Handler>)[method];
  const request = new NextRequest(`https://madison.example/api/${route}`, {
    method,
    headers: { host: 'madison.example', origin: 'https://madison.example', 'content-type': 'application/json' },
    body: '{}',
  });
  return handler(request, { params: Promise.resolve(params) });
}

describe.each(handlers.filter(({ asks }) => asks[0] === 'chat' || asks[0] === 'approve'))('$method $route', ({ route, method, asks }) => {
  const right = asks[0] as Right;
  const roles = [null, ...ACCESS_LEVELS.map((level) => ROLE_OF_LEVEL[level])];

  it(`refuses each level without the right to ${right}`, async () => {
    for (const role of roles.filter((one) => !hasRight(one, right))) {
      h.role = role;
      const answer = await ask(route, method);
      expect([role, answer.status]).toEqual([role, 403]);
    }
  });
});

/** Reads the install before it asks who the person is, and is not there in the cloud. */
const SELF_HOSTED = ['setup/zernio-key'];
describe.each(handlers.filter(({ route, asks }) => asks[0] === 'owner' && !SELF_HOSTED.includes(route)))(
  '$method $route',
  ({ route, method }) => {
    it('is for the owner only', async () => {
      for (const role of ['approver', 'member', 'viewer']) {
        h.role = role;
        // 404: a page of a self-hosted Madison, which the cloud does not have.
        expect([403, 404]).toContain((await ask(route, method)).status);
      }
    });
  },
);
