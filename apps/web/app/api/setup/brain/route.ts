import { NextResponse } from 'next/server';
import { z } from 'zod';

import { newDatabaseId } from '@madison/core/api/database-id';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { createChatSession, saveBrainRun, sendChatMessage } from '@madison/core/madison';
import { logger } from '@madison/core/logger';
import { requireModel } from '@madison/core/madison/services/require-model';
import { readModelLogin } from '@madison/core/madison/setup/read-setup';

import { afterAnswer } from '@/libs/api/after-answer';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireOnboardingChange } from '@/libs/setup/require-setup-api';
import { brainBuildMessage } from '@/libs/setup/brain-build';
import { normalizeWebsiteUrl, normalizeWebUrl, WEB_URL_ERROR } from '@/libs/utils/website-url';

export const maxDuration = 60;

/** The title of the chat that the run opens: the same words as the button of the Brain page. */
const TITLE = 'Build my brain';

const bodySchema = z.object({
  // One line of plain text: it goes into the message for Madison.
  brand: z
    .string()
    .trim()
    .min(1, { error: 'Type the brand name' })
    .max(80, { error: 'The brand name is at most 80 characters' })
    .refine((brand) => !/[\p{Cc}\p{Cf}"`]/u.test(brand), { error: 'The brand name cannot have quotes or control characters' }),
  website: z.string().max(2048),
});

/**
 * The web address of the brand: http(s) on a public domain name, with no user or password in it (both checks of website-url.ts),
 * as the URL parser writes it (a quote or a space in its path is encoded). No IP address and no localhost; a name that points to
 * a private address is not checked here: the owner can give such a page to any chat already.
 */
function websiteOf(input: string): string | null {
  const url = normalizeWebUrl(input);
  if (!url || !normalizeWebsiteUrl(url)) return null;
  return new URL(url).href;
}

/**
 * The Brain step of the first-run page, "Build from a website": a chat of the signed-in owner that runs the company-brain skill on
 * the brand and its website. Its edits are staged like those of any chat, and the person publishes them there. Refused while the
 * agent service is down or its runtime (Claude, Codex or Gemini) has no login. Answers the chat's id.
 */
export const POST = withApiErrors('setup/brain', async (request: Request) => {
  await requireOnboardingChange(request);
  const staff = await requireStaffApi();
  const input = await readJsonBody(request);
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  const website = websiteOf(parsed.data.website);
  if (!website) throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: WEB_URL_ERROR, param: 'website' });
  await requireModel({ workspaceId: staff.workspaceId });
  // The agent service's login, or in the cloud the workspace's model and its key. A read that fails gives no login.
  const state = await readModelLogin();
  // Every runtime reads the website: Claude Code with its own WebFetch (Madison's web_fetch in the cloud), Codex and Gemini with
  // Madison's web_fetch. Each needs its own login: Claude's on a Claude install, Codex's sign-in or a Gemini key on those, and
  // in the cloud the workspace's key of its provider.
  const model = state.model;
  if (model && model.runtime !== 'claude') {
    if (model.needed || !model.signedIn)
      throw new ApiError({
        code: ErrorCodes.INVALID_RESOURCE_STATE,
        status: 409,
        message: `Madison is not logged in to ${model.runtime === 'codex' ? 'OpenAI (Codex)' : 'Gemini'} now. Build the brain later from the Brain page.`,
      });
  } else if (state.claude?.state !== 'ok')
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Madison is not logged in to Claude now. Build the brain later from the Brain page.',
    });
  const session = await createChatSession({
    workspaceId: staff.workspaceId,
    userEmail: staff.email,
    permissionMode: 'default',
    title: TITLE,
  });
  const sent = await sendChatMessage({
    workspaceId: staff.workspaceId,
    sessionId: session.id,
    messageId: newDatabaseId(),
    text: brainBuildMessage({ brand: parsed.data.brand, website }),
    images: [],
    userEmail: staff.email,
    later: afterAnswer,
  });
  if (!sent) throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 500, message: 'The chat of the run was not found' });
  // The Brain step of every window shows this run, also one that an agent started. The run goes on when this is not stored.
  try {
    await saveBrainRun(session.id, website);
  } catch {
    logger.warn('[setup/brain] the run is not kept for the set-up page');
  }
  return NextResponse.json({ sessionId: session.id }, { status: 201, headers: NO_STORE });
});
