// Shapes from docs/internals/agent-api.md. Keep in sync with the contract, not the other way round.

export type PermissionMode = 'default' | 'plan'
export type SessionStatus = 'idle' | 'queued' | 'running' | 'waiting' | 'closed'

export type Session = {
  id: string
  sdkSessionId: string | null
  userEmail: string
  permissionMode: PermissionMode
  model: string | null
  status: SessionStatus
  lastSeq: number
  createdAt: string
  updatedAt: string
}

export type AgentEvent = {
  seq: number | null
  sessionId: string
  ts: string
  type: string
  payload: Record<string, unknown>
}

export type PersistedEvent = AgentEvent & { seq: number }

export type QuestionSpec = {
  question: string
  header: string
  multiSelect: boolean
  options: { label: string; description: string }[]
}

export type AgentRequest =
  | { requestId: string; kind: 'question'; toolUseId: string; questions: QuestionSpec[] }
  | { requestId: string; kind: 'permission'; toolUseId: string; toolName: string; input: Record<string, unknown> }
  | { requestId: string; kind: 'plan'; toolUseId: string; plan: string }

export type RequestKind = AgentRequest['kind']

export type RequestReply =
  | { kind: 'question'; answers: Record<string, string>; userEmail?: string }
  | { kind: 'permission'; decision: 'allow' | 'deny'; message?: string; userEmail?: string }
  | { kind: 'plan'; decision: 'approve' | 'reject'; feedback?: string; userEmail?: string }

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed'

export type Job = {
  id: string
  kind: string
  params: Record<string, unknown>
  status: JobStatus
  result: Record<string, unknown> | null
  error: { code: string; message: string } | null
  costUsd: number | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export type ErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'invalid_request'
  | 'conflict'
  | 'busy'
  | 'internal'
  // POST /rules/draft (rule-draft.ts): no Claude login, a run that took too long, a run that failed.
  | 'login_needed'
  | 'timeout'
  | 'draft_failed'

export class HttpError extends Error {
  status: number
  code: ErrorCode
  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const invalid = (message: string) => new HttpError(400, 'invalid_request', message)
export const notFound = (message: string) => new HttpError(404, 'not_found', message)
export const conflict = (message: string) => new HttpError(409, 'conflict', message)
/** For a chat that was deleted in another page. */
export const CHAT_CLOSED = 'This chat was deleted. Restore it in Deleted, or start a new one.'

// ---- jobs (docs/internals/agent-api.md#jobs)

/** `job.error.code` when a job fails; the HTTP codes above are for the API itself. */
export type JobErrorCode = 'not_found' | 'invalid_request' | 'invalid_result' | 'internal'

export class JobError extends Error {
  code: JobErrorCode
  /** What the agent run cost before it failed, when it ran at all. */
  costUsd: number | null
  constructor(code: JobErrorCode, message: string, costUsd: number | null = null) {
    super(message)
    this.code = code
    this.costUsd = costUsd
  }
}
