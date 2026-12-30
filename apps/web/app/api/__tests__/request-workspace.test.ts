import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { workspaceContext } from '@madison/core/madison/workspace-context';

// In a hosted Madison every request of a person works in that person's workspace. Routes open it in `withApiErrors`,
// pages and layouts in `withStaffWorkspace`. The walk below fails for a route, page, layout or server action that
// does not go through one of them, unless it is on the short list of those that read no workspace's data.

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  requireStaff: vi.fn(),
  opened: [] as string[],
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/madison/workspaces', async () => {
  const { runInWorkspaceContext } = await import('@madison/core/madison/workspace-context-store');
  return {
    withMadisonRequest: (workspaceId: string, run: () => Promise<unknown>, _settings?: unknown, userId?: string) => {
      h.opened.push(workspaceId);
      return runInWorkspaceContext({ workspaceId, company: { workspace: { id: workspaceId } }, zernioKey: null, userId } as never, run);
    },
  };
});
vi.mock('@/libs/auth', async () => {
  const { withMadisonRequest } = await import('@madison/core/madison/workspaces');
  return {
    requireStaffApi: h.requireStaffApi,
    withStaffWorkspace: async (run: (staff: unknown) => Promise<unknown>) => {
      const staff = (await h.requireStaff()) as { workspaceId?: string };
      return staff.workspaceId ? withMadisonRequest(staff.workspaceId, () => run(staff)) : run(staff);
    },
  };
});

import { withApiErrors, zodToApiError } from '@/libs/api/route';

const APP = join(__dirname, '../../..');
const filesUnder = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
const appFiles = filesUnder(join(APP, 'app')).map((path) => relative(APP, path));
const source = (file: string) => readFileSync(join(APP, file), 'utf8');

/** Routes that run with no workspace, and why. */
const ROUTES_WITHOUT_WORKSPACE: Record<string, string> = {
  'app/api/auth/[...all]/route.ts': 'the login itself: before it there is no session, so no workspace',
  'app/api/join/route.ts': 'a person with no workspace yet joins one (withoutWorkspace): libs/join.ts checks the person and the page',
  'app/api/join/own/route.ts': 'the same person makes their own: the sign-up of the login, for the logged-in person',
  'app/api/settings/zernio-login/route.ts':
    'the owner’s Zernio login, stored and removed in transactions of its own (withoutWorkspace): requireOwnerChange or requireStaffApi in each',
  'app/api/settings/zernio-login/callback/route.ts':
    'the way back from Zernio, the same: requireStaffApi, the signed cookie of the start, and the role of the person',
  'app/api/workspace/delete/route.ts': 'the delete (withoutWorkspace): deleteCaller checks the person, and it opens the workspace itself',
  'app/api/staff/workspace-actions/route.ts':
    'a staff action of Zernio’s admin, with a signature: it opens the workspace that the action names',
  'app/mcp/route.ts': 'a program with a key, self-hosted only: libs/mcp/caller.ts finds its person, in the one workspace of the install',
  'app/api/health/route.ts': 'the health check: one `select 1`, no workspace data',
};
/** Pages and server actions that do not open a workspace, and why. */
const PAGES_WITHOUT_WORKSPACE: Record<string, string> = {
  'app/layout.tsx': 'the root layout: no data, before any login',
  'app/login/page.tsx': 'the login page',
  'app/join/page.tsx': 'the offer of an invite, for a person with no workspace yet: libs/join.ts reads what waits for them',
  'app/error.tsx': 'the page of an error: it reads nothing',
  'app/not-found.tsx': 'no such address: it reads nothing',
  'app/(app)/error.tsx': 'the page of an error inside the app: it reads nothing',
  'app/(app)/not-found.tsx': 'no such address inside the app: it reads nothing',
  'app/(app)/reports/page.tsx': 'only a redirect to Monitoring, which opens the workspace',
  'app/waitlist/page.tsx': 'the waitlist page, for a person with no workspace',
  'app/delete-workspace/page.tsx': 'the owner of a workspace whose delete stopped halfway: nothing opens that workspace any more',
  'app/workspace-deleted/page.tsx': 'the last page after a delete: no data, logged out',
  'app/admin/page.tsx': 'the staff page: every workspace through the staff login (requireCloudStaff, getStaffDb)',
  'app/admin/actions.ts': 'the staff actions: requireCloudStaff in each, the staff login, no workspace',
};

describe('every route opens the workspace of its person', () => {
  const routes = appFiles.filter((file) => /(^|\/)route\.(ts|tsx|js)$/.test(file));

  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThan(50);
    for (const file of Object.keys(ROUTES_WITHOUT_WORKSPACE)) expect(routes).toContain(file);
  });

  it('only the listed routes have a gate of their own (`withoutWorkspace`), and the delete of a workspace asks its gate first', () => {
    const own = routes.filter((file) => /\bwithoutWorkspace\b/.test(source(file)));
    expect(own.filter((file) => !(file in ROUTES_WITHOUT_WORKSPACE))).toEqual([]);
    expect(source('app/api/workspace/delete/route.ts')).toMatch(/=> \{\n {2}const caller = await deleteCaller\(request\);/);
  });

  it.each(routes.filter((file) => !(file in ROUTES_WITHOUT_WORKSPACE)))('%s: each method is withApiErrors of libs/api/route', (file) => {
    // The callbacks of a program, with its own secret, have the same wrapper under another name (own-page.test.ts).
    const text = file.startsWith('app/api/internal/') ? source(file).replaceAll('withServiceErrors', 'withApiErrors') : source(file);
    expect(text).toMatch(/import \{[^}]*\bwithApiErrors\b[^}]*\} from '@\/libs\/api\/route';/);
    const methods = [...text.matchAll(/export\s+(?:const|async function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)];
    expect(methods.length).toBeGreaterThan(0);
    // selfHostedOnly (libs/api/self-hosted-only.ts) answers 404 in the cloud before anything runs; self-hosted, the route is
    // withApiErrors as every other.
    for (const method of methods)
      expect(text.slice(method.index)).toMatch(/^export const [A-Z]+ = (?:selfHostedOnly\(\s*)?withApiErrors\(/);
    // No method exported another way (export { x as GET }).
    expect(text).not.toMatch(/export\s*\{[^}]*\b(as\s+)?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b[^}]*\}/);
  });
});

describe('every page, layout and server action opens the workspace of its person', () => {
  const pages = appFiles.filter((file) => /\/(page|layout|template|default|not-found|error)\.(tsx|ts)$/.test(file));
  const actions = appFiles.filter((file) => /\.(ts|tsx)$/.test(file) && /['"]use server['"]/.test(source(file)));

  it('finds them', () => {
    expect(pages.length).toBeGreaterThan(10);
    for (const file of Object.keys(PAGES_WITHOUT_WORKSPACE)) expect([...pages, ...actions]).toContain(file);
  });

  it.each(pages.filter((file) => !(file in PAGES_WITHOUT_WORKSPACE)))('%s: runs in withStaffWorkspace, never the bare gate', (file) => {
    const text = source(file);
    expect(text).toMatch(/return withStaffWorkspace\(/);
    expect(text).not.toMatch(/\brequireStaff\(/);
    // Nothing is awaited before the workspace opens: a read there would run with no workspace.
    expect(text).toMatch(/^export default async function \w+\(/m);
    const body = text.slice(text.search(/^export default async function/m));
    expect(body.slice(0, body.indexOf('return withStaffWorkspace('))).not.toMatch(/\bawait\b/);
    expect(text).not.toMatch(/\bgenerateMetadata\b/);
  });

  it('only the frame, the set-up page, the export and delete, and the chat of its build open before the set-up is finished: every other page leads to it', () => {
    const during = pages.filter((file) => /\bduringSetup\b|\bDURING_SETUP\b/.test(source(file)));
    expect(during.sort()).toEqual([
      'app/(app)/chat/page.tsx',
      'app/(app)/layout.tsx',
      'app/(app)/setup/page.tsx',
      'app/(app)/setup/your-data/page.tsx',
    ]);
    // The chat asks for the one conversation; it is not open as a page.
    expect(source('app/(app)/chat/page.tsx')).toMatch(/\{ duringSetup: async \(staff\) => isChatOfSetup\(/);
  });

  it.each(actions.filter((file) => !(file in PAGES_WITHOUT_WORKSPACE)))('%s: a server action that is not on the list', (file) => {
    throw new Error(`${file}: open the workspace (withStaffWorkspace) or add it, with the reason, to PAGES_WITHOUT_WORKSPACE`);
  });

  it('keeps the staff page and its actions behind the staff gate', () => {
    expect(source('app/admin/page.tsx')).toMatch(/await requireCloudStaff\(\)/);
    const actionsText = source('app/admin/actions.ts');
    const exported = [...actionsText.matchAll(/export async function (\w+)/g)].map((match) => match[1]);
    expect(exported.length).toBeGreaterThan(0);
    expect(actionsText.match(/requireCloudStaff\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
  });
});

describe('withApiErrors', () => {
  beforeEach(() => {
    h.opened = [];
    h.requireStaffApi.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('in the cloud runs the handler in the workspace of the logged-in member', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    h.requireStaffApi.mockResolvedValue({ userId: 'u', email: 'a@b.c', workspaceId: 'ws-a' });
    const route = withApiErrors('test', async () =>
      Response.json({ in: workspaceContext()?.workspaceId ?? null, by: workspaceContext()?.userId ?? null }),
    );
    const response = await route();
    // The person of the session, whom a settings change's audit names.
    expect(await response.json()).toEqual({ in: 'ws-a', by: 'u' });
    expect(h.opened).toEqual(['ws-a']);
  });

  it('in the cloud answers the gate (401, 403) and runs no handler without a workspace', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    const handler = vi.fn(async () => Response.json({ ran: true }));
    const route = withApiErrors('test', handler);
    h.requireStaffApi.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await route()).status).toBe(401);
    h.requireStaffApi.mockRejectedValueOnce(
      new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: 'No workspace' }),
    );
    expect((await route()).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    expect(h.opened).toEqual([]);
  });

  it('in a self-hosted install runs the handler as before: no gate here, no workspace opened', async () => {
    const route = withApiErrors('test', async () => Response.json({ in: workspaceContext()?.workspaceId ?? null }));
    expect(await (await route()).json()).toEqual({ in: null });
    expect(h.requireStaffApi).not.toHaveBeenCalled();
    expect(h.opened).toEqual([]);
  });
});

describe('zodToApiError', () => {
  const said = (schema: z.ZodType, input: unknown) => {
    const { error } = schema.safeParse(input);
    return zodToApiError(error!, { input }).message;
  };
  it("names the field in plain words, never zod's own", () => {
    expect(said(z.object({ name: z.string().min(1) }), {})).toBe('name is required');
    expect(said(z.object({ name: z.string().min(1) }), { name: '' })).toBe('name: it is empty');
    expect(said(z.object({ name: z.string().min(8) }), { name: 'x' })).toBe('name: it needs at least 8 characters');
    expect(said(z.object({ name: z.string().max(3) }), { name: 'long' })).toBe('name: it is longer than 3 characters');
    expect(said(z.object({ days: z.number().max(30) }), { days: 31 })).toBe('days: the most is 30');
    expect(said(z.object({ mode: z.enum(['a', 'b']) }), { mode: 'c' })).toBe('mode: this value is not valid');
    expect(said(z.array(z.string()), 'x')).toBe('This value is not valid');
  });
  it("keeps the schema's own message", () => {
    expect(said(z.object({ url: z.string().refine(() => false, 'Type an https address') }), { url: 'x' })).toBe(
      'url: Type an https address',
    );
  });
});
