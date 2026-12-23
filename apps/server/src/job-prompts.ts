// What each job kind asks Madison to do, and how its input reaches the prompt. The task blocks and the prompt frame
// are in @madison/jobs (packages/jobs), which the cloud's job Workflow uses too; this file reads what this install has
// (its folder and MCP servers) and fetches the job's input from the app.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildPrompt, type Install, type JobTask, TASKS } from '@madison/jobs'
import type { Config } from './config.ts'
import { liveFolder } from './overlay.ts'
import { JOB_KINDS } from './schema.ts'
import { type Job, JobError } from './types.ts'

export { accountOf, buildPrompt, DATA_FENCE, EMPTY_RESULTS, taskFor, TASKS } from '@madison/jobs'
export type { Install, JobAccount, JobTask } from '@madison/jobs'

export type JobPrompt = { prompt: string; input: unknown }
/** Builds the prompt for a job. Only fixed text, validated ids and data fetched from the app go in. */
export type PromptBuilder = (job: Job, cfg: Config, fetchImpl: typeof fetch) => Promise<JobPrompt>

function installOf(cfg: Config): Install {
  const folder = liveFolder(cfg)
  const read = (path: string): string | null => {
    const file = join(folder, path)
    return existsSync(file) ? readFileSync(file, 'utf8') : null
  }
  return {
    read,
    servers: Object.keys(cfg.mcp.servers),
  }
}

const FETCH_TIMEOUT_MS = 30_000

type AppFetch = { path: string; what: string; maxChars: number; cfg: Config; fetchImpl: typeof fetch }

/** GETs JSON from the app with the callback bearer. 404 is `not_found`; a body over `maxChars` is `invalid_request`. */
async function fetchAppJson({ path, what, maxChars, cfg, fetchImpl }: AppFetch): Promise<unknown> {
  if (!cfg.callbackUrl) throw new JobError('internal', `APP_CALLBACK_URL is not configured; cannot fetch the ${what}`)
  let res: Response
  try {
    res = await fetchImpl(`${cfg.callbackUrl}${path}`, {
      headers: { authorization: `Bearer ${cfg.callbackToken ?? ''}`, accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    throw new JobError('internal', `could not fetch ${what}: ${(err as Error).message}`)
  }
  if (res.status === 404) throw new JobError('not_found', `${what} not found`)
  if (!res.ok) throw new JobError('internal', `could not fetch ${what}: HTTP ${res.status}`)
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new JobError('internal', `${what} is not JSON`)
  }
  if (JSON.stringify(data).length > maxChars) throw new JobError('invalid_request', `${what} is too large to review`)
  return data
}

type JobInput = { kind: string; params: Record<string, unknown>; jobId: string; cfg: Config; fetchImpl: typeof fetch }

/**
 * The job's input, read from the app: `GET $APP_CALLBACK_URL/api/internal/madison/jobs/<kind>/input?jobId=<id>&<params>`.
 * Params are validated ids, dates or id lists (schema.ts), so they are safe in a query string.
 */
export async function fetchJobInput({ kind, params, jobId, cfg, fetchImpl }: JobInput): Promise<unknown> {
  const query = new URLSearchParams({ jobId })
  for (const [key, value] of Object.entries(params)) query.set(key, String(value))
  return fetchAppJson({
    path: `/api/internal/madison/jobs/${kind}/input?${query}`,
    what: `${kind} input for job ${jobId}`,
    maxChars: JOB_KINDS[kind]?.maxInputChars ?? 120_000,
    cfg,
    fetchImpl,
  })
}

/** The builder every kind with a task block shares: fetch the input, frame the task, fence the data. */
const fromTask =
  (kind: string, task: JobTask): PromptBuilder =>
  async (job, cfg, fetchImpl) => {
    const input = await fetchJobInput({ kind, params: job.params, jobId: job.id, cfg, fetchImpl })
    return { prompt: buildPrompt({ kind, job, task, data: input, install: installOf(cfg) }), input }
  }

export const PROMPTS: Record<string, PromptBuilder> = Object.fromEntries(
  Object.entries(TASKS).map(([kind, task]): [string, PromptBuilder] => [kind, fromTask(kind, task)]),
)
