import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { requireStaffApi } from '@/libs/auth';
import { requireOnboardingChange } from '@/libs/setup/require-setup-api';
import { startBrainBuild } from '@/libs/setup/start-brain-build';
import { normalizeWebsiteUrl, normalizeWebUrl, WEB_URL_ERROR } from '@/libs/utils/website-url';

export const maxDuration = 60;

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
  const sessionId = await startBrainBuild(staff, { brand: parsed.data.brand, website });
  return NextResponse.json({ sessionId }, { status: 201, headers: NO_STORE });
});
