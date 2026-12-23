import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { choose, earlierData } from '@/libs/setup/earlier-data';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

/** "Start fresh" needs the word typed in the confirm: the page says what it deletes. */
const bodySchema = z.discriminatedUnion('choice', [
  z.object({ choice: z.literal('keep') }),
  z.object({ choice: z.literal('fresh'), confirm: z.literal('delete') }),
]);

const conflict = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

/**
 * The owner's answer about the data of an earlier Madison: keep it, or start fresh. Signed in, from a page of this app. Nothing is
 * deleted here: `scripts/setup`, which waits in the terminal, reads the answer and deletes the data itself.
 */
export const POST = withApiErrors('setup/earlier-data', async (request: Request) => {
  await requireSetupChange(request);
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: 'Type delete to confirm that the earlier data goes for good.',
    });
  const result = choose(parsed.data.choice);
  if (result === 'no_question') throw conflict('There is no earlier data to choose about.');
  if (result === 'answered') throw conflict('You chose already. Reload the page.');
  if (result === 'not_waiting')
    throw conflict(
      'The set-up in your terminal does not wait any more, so nothing was deleted. Reload the page to see how to start fresh.',
    );
  return NextResponse.json({ earlierData: earlierData() }, { headers: NO_STORE });
});
