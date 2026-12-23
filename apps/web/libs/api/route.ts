import { unstable_rethrow } from 'next/navigation';
import type { ZodError } from 'zod';

import { hasErrorId, reportError } from '@madison/errors';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { isWorkspaceDeleted, WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import { logger } from '@madison/core/logger';
import { withMadisonRequest } from '@madison/core/madison/workspaces';

import { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { opensDuringSetup } from '@/libs/setup/open-during-setup';
import { hasSetup } from '@/libs/setup/self-hosted';
import { setupFirst, waitsForSetup } from '@/libs/setup/setup-gate';

import { BODY_LIMITS, readBytes, refuseManyValues } from './body';
import { isChange, requireOwnPage } from './own-page';

/** Every answer of a staff route: what one person may see now, never cached on the way. */
export const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

const UNEXPECTED = 'Something went wrong in Madison. Try again in a minute.';

type Handler<Args extends unknown[]> = (...args: Args) => Promise<Response>;

/**
 * Wraps a route handler so an `ApiError` becomes its JSON envelope and status, and anything else a logged 500 with an error id.
 * Follows the error wrapper of Zernio's API routes, cut down: no idempotency, staging or request metering.
 *
 * In a hosted Madison (MADISON_MODE=cloud) it is also where a route opens its workspace: the staff gate first (401 signed
 * out, 403 not a member of the workspace that the session names), then the handler runs in that workspace
 * (`withMadisonRequest`), so its reads and writes reach that workspace's rows only. A route with no gate of its own
 * (sign-in, health) does not use it. A self-hosted install is as before.
 *
 * A change (any method but GET, HEAD and OPTIONS) must come from a page of this app (own-page.ts), before anything else is asked. Until
 * the set-up of the workspace is finished it is refused (409), but for the routes of the set-up and those that only stop something (libs/setup/open-during-setup.ts).
 */
export function withApiErrors<Args extends unknown[]>(label: string, handler: Handler<Args>): Handler<Args> {
  return withoutWorkspace(label, inWorkspaceOfCaller(afterSetup(label, handler)));
}

/**
 * `withApiErrors` for the callbacks of the agent service and of setup (api/internal): a program calls them, with a bearer secret, and no
 * page does. So each checks its secret (`requireBearerSecret`) and none looks at a page. In the cloud they do not answer (404, or 401): a
 * cloud agent has a path of its own, which opens the workspace of its job. The walk in app/api/__tests__/own-page.test.ts names each one that changes something.
 */
export function withServiceErrors<Args extends unknown[]>(label: string, handler: Handler<Args>): Handler<Args> {
  return withErrors(label, inWorkspaceOfCaller(handler));
}

const afterSetup =
  <Args extends unknown[]>(label: string, handler: Handler<Args>): Handler<Args> =>
  async (...args) => {
    if (args.length > 0 && isChange(args[0] as Request) && hasSetup()) {
      // Self-hosted, a route has its gate in its handler. The login comes first here too: nothing is read for a person without one.
      if (!isCloudMode()) await requireStaffApi();
      if ((await waitsForSetup()) && !(await opensDuringSetup(label, args))) throw setupFirst();
    }
    return handler(...args);
  };

const inWorkspaceOfCaller =
  <Args extends unknown[]>(handler: Handler<Args>): Handler<Args> =>
  async (...args) => {
    if (!isCloudMode()) return handler(...args);
    const { workspaceId, userId } = await requireStaffApi();
    return withMadisonRequest(workspaceId, () => handler(...args), process.env, userId);
  };

/**
 * The errors of `withApiErrors` and its check of the page alone: no gate, and no workspace is opened. Only for a route of a person who has no workspace yet
 * (api/join), and for the delete of a workspace, which opens it itself: nothing else may open one that is being deleted. Each checks
 * the person itself. The walk in app/api/__tests__/request-workspace.test.ts names each such route.
 */
export function withoutWorkspace<Args extends unknown[]>(label: string, handler: Handler<Args>): Handler<Args> {
  return withErrors(label, async (...args) => {
    // Next gives every handler its request, also one that names no argument. A call with none is no request (a test).
    if (args.length > 0) requireOwnPage(args[0] as Request);
    return handler(...args);
  });
}

function withErrors<Args extends unknown[]>(label: string, handler: Handler<Args>): Handler<Args> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      // Next's own control flow (redirect, notFound, dynamic bail-outs) is not an error.
      unstable_rethrow(error);
      // Drizzle wraps it when a statement of this request meets the delete of its workspace. Nothing is wrong: no alert.
      if (isWorkspaceDeleted(error)) return withNoStore(new WorkspaceDeletedError().toResponse());
      if (error instanceof ApiError) {
        return withNoStore(withErrorId(label, error).toResponse());
      }
      const { text: message } = reportError({ where: label, error, text: UNEXPECTED, log: (line) => logger.error(line) });
      return withNoStore(new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 500, message }).toResponse());
    }
  };
}

/**
 * A failure on Madison's side in its own words gets an id too, so that the person can name it; a 503 says what to do (a missing key, a
 * busy service) and keeps its words. Both are in the log.
 */
function withErrorId(label: string, error: ApiError): ApiError {
  if (error.status < 500) return error;
  if (error.status === 503 || hasErrorId(error.message)) {
    logger.error(`[${label}] ${error.message}`, { error });
    return error;
  }
  const { code, status, param, type, details, retryAfterSeconds } = error;
  const { text: message } = reportError({ where: label, error, text: error.message, log: (line) => logger.error(line) });
  return new ApiError({ code, status, param, type, details, retryAfterSeconds, message });
}

function withNoStore(response: Response): Response {
  response.headers.set('Cache-Control', NO_STORE['Cache-Control']);
  return response;
}

/** The JSON of the request, of at most `limit` bytes and `MAX_VALUES` values (libs/api/body.ts): a larger one is a 413. No limit is none for both. */
export async function readJsonBody(req: Request, limit: number = BODY_LIMITS.DEFAULT): Promise<unknown> {
  try {
    const bytes = await readBytes(req, limit);
    if (limit !== Infinity) refuseManyValues(bytes);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError({ code: ErrorCodes.INVALID_JSON_BODY, message: 'Invalid or missing JSON body' });
  }
}

/** The form of the request, files and all, of at most `limit` bytes: a longer one is a 413. */
export async function readFormData(req: Request, limit: number): Promise<FormData> {
  try {
    const bytes = await readBytes(req, limit);
    return await new Response(bytes, { headers: { 'Content-Type': req.headers.get('content-type') ?? '' } }).formData();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: 'Invalid multipart form data' });
  }
}

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

const valueAt = (input: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>(
    (value, key) => (value !== null && typeof value === 'object' ? (value as Record<PropertyKey, unknown>)[key] : undefined),
    input,
  );

/** Zod's own words, in place of a message that the schema gives: they name types, patterns and symbols. */
const ZOD_WORDS = /^(?:Invalid (?:input|option|string|key|element|date|number)\b|Too (?:small|big)|Unrecognized key)/;

function plainIssue(issue: ZodError['issues'][number]): string {
  if (!ZOD_WORDS.test(issue.message)) return issue.message;
  const isText = 'origin' in issue && issue.origin === 'string';
  if (issue.code === 'too_small') {
    if (!isText) return `the least is ${issue.minimum}`;
    return Number(issue.minimum) === 1 ? 'it is empty' : `it needs at least ${issue.minimum} characters`;
  }
  if (issue.code === 'too_big') return isText ? `it is longer than ${issue.maximum} characters` : `the most is ${issue.maximum}`;
  return 'this value is not valid';
}

/** The first problem zod found, as a 400 that names the field (`param`) so a form can show it there. */
export function zodToApiError(error: ZodError, { input }: { input?: unknown } = {}): ApiError {
  const issue = error.issues[0];
  const path = issue?.path ?? [];
  const param = path.length ? path.map(String).join('.') : undefined;
  const missing = issue?.code === 'invalid_type' && path.length > 0 && valueAt(input, path) === undefined;
  return new ApiError({
    code: missing ? ErrorCodes.MISSING_REQUIRED_FIELD : ErrorCodes.INVALID_FIELD_VALUE,
    message: missing
      ? `${param} is required`
      : !issue
        ? 'This request is not valid'
        : param
          ? `${param}: ${plainIssue(issue)}`
          : sentence(plainIssue(issue)),
    param,
  });
}
