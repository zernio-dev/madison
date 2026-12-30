import { z } from 'zod';

import { ApiError } from '@madison/core/api/errors';
import { type ErrorCode, ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { relayedText, reportError } from '@madison/errors';

/** The refusals of a decision on a staged ad change, in words for the person who decided. */

const refusalSchema = z.object({ error: z.string(), code: z.string().optional() });

/** madison-agentd's own refusal (a change already decided, a busy agent), as `agent-client.ts` relays it elsewhere. */
const agentRefusalSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const AGENT_REFUSALS: Record<string, { code: ErrorCode; status: number }> = {
  not_found: { code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404 },
  invalid_request: { code: ErrorCodes.INVALID_FIELD_VALUE, status: 400 },
  conflict: { code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409 },
  busy: { code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503 },
};

const KNOWN_CODES: readonly string[] = Object.values(ErrorCodes);
const isErrorCode = (code: string | undefined): code is ErrorCode => code !== undefined && KNOWN_CODES.includes(code);

/** "Stage it again" only where nothing was written: after any other 409 the change, or a part of it, may be on the ad network. */
const noWords = (status: number, code?: string): string => {
  if (code === ErrorCodes.CHANGE_PARTLY_APPLIED)
    return 'A part of this change is on the ad network. Check the ad account, and stage only what is missing.';
  // A create can fail halfway on the ad network, whatever the status.
  if (code === ErrorCodes.PLATFORM_API_ERROR)
    return 'A part of this change may be on the ad network. Check the ad account before you stage it again.';
  if (code === ErrorCodes.CHANGE_IN_PROGRESS) return 'This change is in progress. Do not confirm it again.';
  if (code === ErrorCodes.CHANGE_TARGET_CHANGED) return 'The values changed on the ad network. Look at the list and confirm it again.';
  if ([400, 404, 422].includes(status)) return 'Zernio did not accept this change. Ask Madison to stage it again.';
  if (status === 409) return 'This change may be on the ad network. Check the ad account before you stage it again.';
  if (status === 503) return 'Madison is busy. Try again in a minute.';
  if (status >= 500) return 'Zernio did not answer as expected. Check the ad account before you try again.';
  // Zernio can ask for a longer wait than a minute, and its answer does not bring that here.
  if (status === 429) return 'Zernio is busy. Try again later.';
  return 'Zernio did not accept this change. Check Zernio in Settings, and your Zernio plan.';
};

/**
 * Zernio's refusal of the decision, with its code and its words when they are a plain sentence, or madison-agentd's own refusal with
 * its status and message. Zernio's `details` (values of the object, its answer to a list) stay on the server: no page reads them.
 */
export function refusalOf({ status, body }: { status: number; body: unknown }): ApiError {
  const agent = agentRefusalSchema.safeParse(body);
  const relayed = agent.success ? AGENT_REFUSALS[agent.data.error.code] : undefined;
  if (agent.success && relayed) return new ApiError({ ...relayed, message: agent.data.error.message });
  const parsed = refusalSchema.safeParse(body);
  const code = parsed.success && isErrorCode(parsed.data.code) ? parsed.data.code : ErrorCodes.INTERNAL_ERROR;
  const known = parsed.success ? { code, status } : { code, status: 502 };
  const log = (line: string) => logger.error(line);
  const where = `ad change, answer ${status}`;
  if (parsed.success)
    return new ApiError({
      ...known,
      message: relayedText({ where, said: parsed.data.error, text: noWords(status, parsed.data.code), log }),
    });
  const error = agent.success ? `${agent.data.error.code}: ${agent.data.error.message}` : 'an answer with no error in it';
  return new ApiError({
    ...known,
    message: reportError({ where, error, text: 'Madison could not decide this change. Check the ad account before you try again.', log })
      .text,
  });
}
