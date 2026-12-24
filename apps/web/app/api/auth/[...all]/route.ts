import { toNextJsHandler } from 'better-auth/next-js';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { logger } from '@madison/core/logger';
import { reportError } from '@madison/errors';

import { BODY_LIMITS, readBytes } from '@/libs/api/body';
import { getAuth, openSessionLook } from '@/libs/auth';
import { loggedCode, SIGN_IN_BROKE, SIGN_IN_CUT } from '@/libs/auth/sign-in-errors';

/** Google's way back, and Zernio's. */
const isReturn = (request: Request): boolean => /\/callback(\/|$)/.test(new URL(request.url).pathname);

/** One line for a login that came back and did not go on: the code of the reason, and nothing else of an address. */
function logRefused(request: Request, answered: Response): Response {
  if (!isReturn(request)) return answered;
  const code = new URL(answered.headers.get('location') ?? '/', request.url).searchParams.get('error');
  if (code) logger.info('login return refused', { reason: loggedCode(code) });
  return answered;
}

/** The same request, with its body read already and counted (libs/api/body.ts). */
async function withSmallBody(request: Request): Promise<Request> {
  if (!request.body) return request;
  const body = await readBytes(request, BODY_LIMITS.SIGN_IN);
  const { url, method, headers, signal } = request;
  return new Request(url, { method, headers, signal, body });
}

/**
 * The log out. better-auth answers "success" and clears the cookie also when the database did not delete the session. So this looks for it
 * after the answer: while it is there, the person gets an error and keeps the cookie, and can press "Log out" again.
 */
async function signOut(request: Request): Promise<Response> {
  const isOpen = await openSessionLook(request.headers);
  const answered = await getAuth().handler(request);
  if (answered.ok && isOpen && (await isOpen())) throw new Error('the log out did not end the session');
  return answered;
}

/** better-auth answers its own refusals; any other error (no database) ends here: one masked line in the log, and plain words. */
async function answer(request: Request, method: 'GET' | 'POST'): Promise<Response> {
  try {
    const small = await withSmallBody(request);
    if (method === 'POST' && new URL(request.url).pathname === '/api/auth/sign-out') return await signOut(small);
    const answered = await toNextJsHandler(getAuth())[method](small);
    return method === 'GET' ? logRefused(request, answered) : answered;
  } catch (error) {
    if (error instanceof ApiError && error.code === ErrorCodes.PAYLOAD_TOO_LARGE)
      return Response.json({ message: error.message }, { status: error.status, headers: { 'Cache-Control': 'no-store' } });
    const { text: message } = reportError({
      where: `auth, ${method}`,
      error,
      text: 'Madison could not do this now. Try again in a minute.',
      log: (line) => logger.error(line),
    });
    // The person comes back from Google or Zernio in the browser itself: the sign-in page says what happened.
    if (method === 'GET' && isReturn(request)) {
      // With a code, the other side had let the person in. What failed after it is not known here: it can be on either side.
      const code = new URL(request.url).searchParams.get('code') ? SIGN_IN_CUT : SIGN_IN_BROKE;
      return new Response(null, { status: 302, headers: { Location: `/?error=${code}`, 'Cache-Control': 'no-store' } });
    }
    return Response.json({ message }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}

export const GET = (request: Request): Promise<Response> => answer(request, 'GET');
export const POST = (request: Request): Promise<Response> => answer(request, 'POST');
