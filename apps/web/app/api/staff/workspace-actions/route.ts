import { z } from 'zod';

import { ApiError } from '@madison/core/api/errors';
import { WORKSPACE_ID_PATTERN } from '@madison/core/db/workspace-setting';
import { LimitsActionError } from '@madison/core/limits/admin';
import { CapConfigError, WORKSPACE_CAP_NAMES } from '@madison/core/limits/policy';
import { runStaffRequest } from '@madison/core/limits/staff-request';
import { logger } from '@madison/core/logger';
import { reportError } from '@madison/errors';

import { readBytes } from '@/libs/api/body';
import { NO_STORE } from '@/libs/api/route';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { isSigned, staffActionsSecret, wrongTries } from '@/libs/staff-actions/signature';

/**
 * The way in of Zernio's own admin (packages/core/limits/README.md): pause or resume a workspace, clear its flag, set its caps. Only the
 * server of Zernio calls it, with a signature and no cookie. It is a 404 in a self-hosted install and without its secret.
 */

const BODY_MAX = 16 * 1024;

const about = {
  requestId: z.uuid().toLowerCase(),
  workspaceId: z.string().regex(WORKSPACE_ID_PATTERN),
  staffZernioId: z.string().regex(/^[0-9a-f]{24}$/),
  // The database takes no NUL character and no half emoji: with one, the request would fail each time.
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((text) => text.isWellFormed() && !text.includes('\0')),
};
const Body = z.discriminatedUnion('action', [
  z.strictObject({ ...about, action: z.enum(['pause', 'resume', 'clear_flag']) }),
  z
    .strictObject({
      ...about,
      action: z.literal('set_caps'),
      caps: z.record(z.string(), z.unknown()).default({}),
      clear: z.array(z.string()).default([]),
    })
    .refine(({ caps, clear }) => Object.keys(caps).length + clear.length > 0 && !clear.some((name) => Object.hasOwn(caps, name))),
]);

const wrong = wrongTries();

const answer = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: NO_STORE });
const refuse = (status: number, error: string, more: { cap?: string } = {}) => answer(status, { ok: false, error, ...more });

function parsed(bytes: Uint8Array): z.infer<typeof Body> | null {
  try {
    return Body.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  const secret = isCloudMode() ? staffActionsSecret() : null;
  if (!secret) return refuse(404, 'not_found');
  // Cloudflare sets this header itself: a caller cannot choose it.
  const address = request.headers.get('cf-connecting-ip') ?? '';
  if (wrong.tooMany(address)) return refuse(429, 'too_many_tries');
  try {
    const bytes = await readBytes(request, BODY_MAX).catch((error: unknown) => {
      if (error instanceof ApiError) throw error;
      return null;
    });
    // The caller stopped in the middle of the body. Anybody can do that, so it is a wrong try and no error of the app.
    if (!bytes) {
      wrong.add(address);
      return refuse(400, 'bad_request');
    }
    if (!isSigned(request.headers, bytes, secret)) {
      wrong.add(address);
      logger.warn('[staff-actions] refused: the signature or the time of a request is wrong');
      return refuse(401, 'not_signed');
    }
    const body = parsed(bytes);
    if (!body) return refuse(400, 'bad_request');
    if (body.action === 'set_caps') {
      const cap = Object.entries(body.caps).find(([, value]) => typeof value !== 'number')?.[0];
      const unknown = body.clear.find((name) => !(WORKSPACE_CAP_NAMES as readonly string[]).includes(name));
      if (cap ?? unknown) return refuse(400, 'bad_cap', { cap: cap ?? unknown });
    }
    const { staffZernioId, ...rest } = body;
    const workspace = await runStaffRequest({ ...rest, actor: `zernio:${staffZernioId}` });
    return workspace ? answer(200, { ok: true, workspace }) : refuse(409, 'already_received');
  } catch (error) {
    if (error instanceof CapConfigError) return refuse(400, 'bad_cap', { cap: error.cap });
    if (error instanceof LimitsActionError)
      return error.code === 'no_workspace'
        ? refuse(404, 'no_workspace')
        : error.code === 'deleting'
          ? refuse(409, 'deleting')
          : refuse(400, 'bad_request');
    if (error instanceof ApiError && error.status === 413) return refuse(413, 'too_large');
    reportError({ where: 'staff-actions', error, text: 'A staff action failed', log: (line) => logger.error(line) });
    return refuse(500, 'failed');
  }
}
