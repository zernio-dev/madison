import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { isValidObjectId } from '@madison/core/api/database-id';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import {
  agentJobKindSchema,
  fitJobInput,
  JOB_INPUT_MAX_CHARS,
  jobParamsSchemas,
  readHourlyTriageInput,
  readKeywordAuditInput,
  readReportSnapshotInput,
} from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors, zodToApiError } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';
import { takeAccountChanges } from '@/libs/setup/take-account-changes';

const jobInputParamsSchema = z.object({ kind: agentJobKindSchema });
const jobId = z.string().refine(isValidObjectId, { error: 'Invalid jobId format' });
const jobInputQuerySchemas = {
  'hourly-triage': jobParamsSchemas['hourly-triage'].extend({ jobId }),
  'daily-review': jobParamsSchemas['daily-review'].extend({ jobId }),
  'weekly-review': jobParamsSchemas['weekly-review'].extend({ jobId }),
  'keyword-audit': jobParamsSchemas['keyword-audit'].extend({ jobId }),
};

function parse<T extends z.ZodType>(schema: T, query: Record<string, string>): z.infer<T> {
  const parsed = schema.safeParse(query);
  if (!parsed.success) throw zodToApiError(parsed.error, { input: query });
  return parsed.data;
}

function readInput({ kind, query }: { kind: z.infer<typeof agentJobKindSchema>; query: Record<string, string> }) {
  switch (kind) {
    case 'hourly-triage':
      return readHourlyTriageInput(parse(jobInputQuerySchemas[kind], query));
    case 'daily-review':
      return readReportSnapshotInput({ kind: 'daily', ...parse(jobInputQuerySchemas[kind], query) });
    case 'weekly-review': {
      const { jobId: id, weekEnding, customerId } = parse(jobInputQuerySchemas[kind], query);
      return readReportSnapshotInput({ kind: 'weekly', jobId: id, date: weekEnding, customerId });
    }
    case 'keyword-audit':
      return readKeywordAuditInput(parse(jobInputQuerySchemas[kind], query));
  }
}

/**
 * What madison-agentd reads before it runs a job the web app asked for: the job and the params the request carried, read
 * from Madison's database.
 */
export const GET = selfHostedOnly(
  withServiceErrors('internal/madison/job-input', async (request: NextRequest, segment: { params: Promise<{ kind: string }> }) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    await takeAccountChanges();
    const params = await segment.params;
    const parsedParams = jobInputParamsSchema.safeParse(params);
    if (!parsedParams.success) throw zodToApiError(parsedParams.error, { input: params });
    const { kind } = parsedParams.data;
    const query = Object.fromEntries(request.nextUrl.searchParams);
    const read = await readInput({ kind, query });
    if (!read) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such job or sweep', param: 'jobId' });
    const { input, trimmed } = fitJobInput({ input: read, maxChars: JOB_INPUT_MAX_CHARS[kind] });
    if (trimmed.length > 0) logger.warn('[internal/madison/job-input] trimmed', { kind, jobId: query.jobId, trimmed });
    return NextResponse.json(input, { headers: NO_STORE });
  }),
);
