import { JOB_INPUT_MAX_CHARS, jobParamsSchemas } from '@madison/core/madison/jobs/contract';
import { fitJobInput } from '@madison/core/madison/jobs/fit-input';
import { readHourlyTriageInput } from '@madison/core/madison/services/read-hourly-triage-input';
import { readKeywordAuditInput } from '@madison/core/madison/services/read-keyword-audit-input';
import { readReportSnapshotInput } from '@madison/core/madison/services/read-report-snapshot-input';
import { buildPrompt, EMPTY_RESULTS, JOB_KINDS, TASKS, type Install } from '@madison/jobs';
import { z } from 'zod';
import type { RunLogger } from '../run-scheduled';
import type { AgentJobParams, JobPrompt } from './jobs';

/** What a cloud job's sandbox has, for its prompt: Zernio's MCP server only, and the brain read-only as its working folder. */
export const CLOUD_JOB_INSTALL: Omit<Install, 'read'> = { servers: ['zernio'] };

/** Rounds of brain reads for one prompt: each round reads the files the last one asked for. */
const MAX_READ_ROUNDS = 5;

const jobId = z.string().min(1);

/**
 * The job's input, as the web app's input route reads it for madison-agentd (apps/web/app/api/internal/madison/jobs/
 * [kind]/input/route.ts): the params the job carries, checked, then the kind's reader. Null when the job or its sweep is
 * gone. Runs in the job's workspace.
 */
export async function readJobInput(job: AgentJobParams): Promise<unknown> {
  const query = { ...job.params, jobId: job.jobId };
  switch (job.kind) {
    case 'hourly-triage':
      return readHourlyTriageInput(jobParamsSchemas[job.kind].extend({ jobId }).parse(query));
    case 'daily-review':
      return readReportSnapshotInput({ kind: 'daily', ...jobParamsSchemas[job.kind].extend({ jobId }).parse(query) });
    case 'weekly-review': {
      const { weekEnding, customerId } = jobParamsSchemas[job.kind].extend({ jobId }).parse(query);
      return readReportSnapshotInput({ kind: 'weekly', jobId: job.jobId, date: weekEnding, customerId });
    }
    case 'keyword-audit':
      return readKeywordAuditInput(jobParamsSchemas[job.kind].extend({ jobId }).parse(query));
  }
}

/**
 * The job's prompt, built by the same function as madison-agentd's (@madison/jobs › buildPrompt) with the cloud's install.
 * The prompt names the brain's files it finds (`readFile`, a path from the brain's root); the builder reads them as it
 * goes, so it runs again with each round of files it asked for until it asks for none it has not had.
 */
export async function buildCloudPrompt({
  job,
  input,
  readFile,
}: {
  job: AgentJobParams;
  input: unknown;
  readFile: (path: string) => Promise<string | null>;
}): Promise<string> {
  const task = TASKS[job.kind];
  if (!task) throw new Error(`No prompt for the job kind "${job.kind}"`);
  const files = new Map<string, string | null>();
  for (let round = 0; round < MAX_READ_ROUNDS; round++) {
    const missing = new Set<string>();
    const read = (path: string): string | null => {
      if (files.has(path)) return files.get(path) ?? null;
      missing.add(path);
      return null;
    };
    const prompt = buildPrompt({ kind: job.kind, job: { params: job.params }, task, data: input, install: { ...CLOUD_JOB_INSTALL, read } });
    if (missing.size === 0) return prompt;
    for (const path of missing) files.set(path, await readFile(path));
  }
  throw new Error(`The prompt of the ${job.kind} job kept asking for brain files`);
}

/**
 * The `prepare` of a job's Workflow: its input (`readInput`, which reads it in the job's workspace), cut to the kind's
 * size as the input route cuts it and sent through JSON as madison-agentd receives it, then its prompt, built after the
 * workspace's transaction has ended; or the answer itself when the input holds nothing to judge. An input still over the
 * kind's cap is refused, as madison-agentd refuses it (`invalid_request`, "too large to review").
 */
export async function prepareJobPrompt({
  job,
  readInput,
  readFile,
  logger,
}: {
  job: AgentJobParams;
  readInput: () => Promise<unknown>;
  readFile: (path: string) => Promise<string | null>;
  logger: Pick<RunLogger, 'warn'>;
}): Promise<JobPrompt> {
  const read = await readInput();
  if (!read) return null;
  const fitted = fitJobInput({ input: read, maxChars: JOB_INPUT_MAX_CHARS[job.kind] });
  if (fitted.trimmed.length > 0) logger.warn('Agent job input trimmed', { kind: job.kind, jobId: job.jobId, trimmed: fitted.trimmed });
  const text = JSON.stringify(fitted.input);
  const max = JOB_KINDS[job.kind]?.maxInputChars ?? 0;
  if (text.length > max) return { refused: `the ${job.kind} input is too large to review (${text.length} > ${max} characters)` };
  const input: unknown = JSON.parse(text);
  const empty = EMPTY_RESULTS[job.kind]?.(input);
  if (empty) return { empty, input };
  return { prompt: await buildCloudPrompt({ job, input, readFile }), input };
}
