import { DatabaseSync } from 'node:sqlite'
import type { AgentEvent, AgentRequest, Job, JobStatus, PermissionMode, PersistedEvent, Session, SessionStatus } from './types.ts'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  sdk_session_id TEXT,
  user_email TEXT NOT NULL,
  permission_mode TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  acked_seq INTEGER NOT NULL DEFAULT 0,
  last_cost REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  callback_app TEXT
);
CREATE TABLE IF NOT EXISTS events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS messages (
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (session_id, message_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS conversations (
  session_id TEXT NOT NULL,
  conversation TEXT NOT NULL,
  PRIMARY KEY (session_id, conversation)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS requests (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  open INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS requests_open ON requests (session_id, open);
CREATE TABLE IF NOT EXISTS custom_answers (
  session_id TEXT NOT NULL,
  server TEXT NOT NULL,
  PRIMARY KEY (session_id, server)
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  params TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT,
  error TEXT,
  cost_usd REAL,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  callback_done INTEGER NOT NULL DEFAULT 0,
  callback_app TEXT
);
CREATE TABLE IF NOT EXISTS ad_change_batches (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  record TEXT NOT NULL
);
`

type Row = Record<string, any>

/**
 * A point in the Claude conversation: the SDK session file and the last entry kept from it. `uuid` null with
 * `sdkSessionId` null is the start of a conversation, before any message.
 */
export type ChainPoint = { sdkSessionId: string | null; uuid: string | null }

export const CONVERSATION_START: ChainPoint = { sdkSessionId: null, uuid: null }

const toSession = (r: Row): Session => ({
  id: r.id,
  sdkSessionId: r.sdk_session_id ?? null,
  userEmail: r.user_email,
  permissionMode: r.permission_mode,
  provider: r.provider ?? null,
  model: r.model ?? null,
  status: r.status,
  lastSeq: r.last_seq,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

const toEvent = (r: Row): PersistedEvent => ({
  seq: r.seq,
  sessionId: r.session_id,
  ts: r.ts,
  type: r.type,
  payload: JSON.parse(r.payload),
})

const toJob = (r: Row): Job => ({
  id: r.id,
  kind: r.kind,
  params: JSON.parse(r.params),
  status: r.status,
  result: r.result ? JSON.parse(r.result) : null,
  error: r.error ? JSON.parse(r.error) : null,
  costUsd: r.cost_usd ?? null,
  createdAt: r.created_at,
  startedAt: r.started_at ?? null,
  finishedAt: r.finished_at ?? null,
})

export type EventListener = (event: AgentEvent) => void

/**
 * SQLite-backed state: sessions, the per-session event log, open requests and jobs.
 * Also the in-process fan-out for live subscribers (SSE streams, the callback sender).
 */
export class Store {
  db: DatabaseSync
  private listeners = new Map<string, Set<EventListener>>()
  private anyListeners = new Set<(event: PersistedEvent) => void>()
  now: () => Date

  constructor(path: string, now: () => Date = () => new Date()) {
    this.db = new DatabaseSync(path)
    this.now = now
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    this.db.exec(SCHEMA)
    this.migrate()
  }

  /** Columns added after a database was created. `CREATE TABLE IF NOT EXISTS` does not add them to an existing table. */
  private migrate(): void {
    const add = (table: string, column: string, type: string) => {
      const columns = this.db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => row.name)
      if (!columns.includes(column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    }
    for (const table of ['sessions', 'jobs']) add(table, 'callback_app', 'TEXT')
    // Rewinding a chat to a message (POST /sessions/:id/rewind). Rows from before stay NULL: their sessions resume as
    // before, and their messages cannot be rewound to, because nobody recorded where they continued from.
    add('sessions', 'chain_sdk_session', 'TEXT')
    add('sessions', 'chain_uuid', 'TEXT')
    add('sessions', 'resume_at', 'TEXT')
    add('sessions', 'compacted_seq', 'INTEGER NOT NULL DEFAULT 0')
    // The host of OpenRouter where the conversation ran, while that was a custom endpoint of Codex (`openRouterHostOf`).
    add('conversations', 'openrouter_host', 'TEXT')
    add('sessions', 'undo_known', 'INTEGER NOT NULL DEFAULT 0')
    add('sessions', 'undo_sdk_session', 'TEXT')
    add('sessions', 'undo_chain_sdk_session', 'TEXT')
    add('sessions', 'undo_chain_uuid', 'TEXT')
    add('messages', 'anchor_known', 'INTEGER NOT NULL DEFAULT 0')
    add('messages', 'anchor_sdk_session', 'TEXT')
    add('messages', 'anchor_uuid', 'TEXT')
    // The provider that a person chose for the chat (POST /sessions/:id/model). Chats from before have none.
    add('sessions', 'provider', 'TEXT')
    // When the chat was deleted, so the purge knows when its 30 days are over. Sessions closed before the column existed
    // count from the first start that has it, so no deleted chat loses its days at the deploy.
    const hadClosedAt = (this.db.prepare('PRAGMA table_info(sessions)').all() as Row[]).some((row) => row.name === 'closed_at')
    add('sessions', 'closed_at', 'TEXT')
    if (!hadClosedAt) this.db.prepare("UPDATE sessions SET closed_at = ? WHERE status = 'closed'").run(this.ts())
  }

  close(): void {
    this.db.close()
  }

  private ts(): string {
    return this.now().toISOString()
  }

  // ---- sessions

  createSession(input: {
    id: string
    userEmail: string
    permissionMode: PermissionMode
    provider?: Session['provider']
    model: string | null
    callbackApp?: string | null
  }): Session {
    const ts = this.ts()
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_email, permission_mode, provider, model, status, created_at, updated_at, callback_app)
         VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?)`,
      )
      .run(input.id, input.userEmail, input.permissionMode, input.provider ?? null, input.model, ts, ts, input.callbackApp ?? null)
    return this.getSession(input.id)!
  }

  getSession(id: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id)
    return row ? toSession(row) : null
  }

  listSessionsByStatus(statuses: SessionStatus[]): Session[] {
    const marks = statuses.map(() => '?').join(',')
    return this.db
      .prepare(`SELECT * FROM sessions WHERE status IN (${marks}) ORDER BY updated_at`)
      .all(...statuses)
      .map(toSession)
  }

  updateSession(
    id: string,
    patch: Partial<{
      sdkSessionId: string | null
      permissionMode: PermissionMode
      status: SessionStatus
      provider: Session['provider']
      model: string | null
    }>,
  ): void {
    const sets: string[] = []
    const vals: (string | null)[] = []
    if ('sdkSessionId' in patch) {
      sets.push('sdk_session_id = ?')
      vals.push(patch.sdkSessionId ?? null)
    }
    if (patch.permissionMode) {
      sets.push('permission_mode = ?')
      vals.push(patch.permissionMode)
    }
    if (patch.status) {
      sets.push('status = ?')
      vals.push(patch.status)
    }
    // Closing starts the purge clock; any other status (a restore) stops it.
    if (patch.status) {
      sets.push('closed_at = ?')
      vals.push(patch.status === 'closed' ? this.ts() : null)
    }
    if ('provider' in patch) {
      sets.push('provider = ?')
      vals.push(patch.provider ?? null)
    }
    if ('model' in patch) {
      sets.push('model = ?')
      vals.push(patch.model ?? null)
    }
    sets.push('updated_at = ?')
    vals.push(this.ts())
    this.db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id)
  }

  /** Closed sessions whose close is older than `before` (ISO): the deleted chats the purge removes for good. */
  listClosedBefore(before: string): Session[] {
    return this.db
      .prepare("SELECT * FROM sessions WHERE status = 'closed' AND closed_at IS NOT NULL AND closed_at < ? ORDER BY closed_at")
      .all(before)
      .map(toSession)
  }

  /**
   * Keeps the id of a conversation that Codex or Gemini has just made for the chat, also when the chat closed meanwhile and never reads
   * from it: its files are there. False when the chat is gone.
   */
  addConversation(id: string, conversation: string, openRouterHost: string | null = null): boolean {
    if (!this.getSession(id)) return false
    this.db.prepare('INSERT OR IGNORE INTO conversations (session_id, conversation) VALUES (?, ?)').run(id, conversation)
    if (openRouterHost !== null)
      this.db
        .prepare('UPDATE conversations SET openrouter_host = ? WHERE session_id = ? AND conversation = ?')
        .run(openRouterHost, id, conversation)
    return true
  }

  /**
   * The ids of every agent conversation that the chat had, the oldest first: a rewind goes on in a new one, and the one before it stays
   * with its runtime. They are in these rows only, so whoever deletes their files reads them before `deleteSession`. The events and
   * messages have those from before the table.
   */
  conversationsOf(id: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT json_extract(payload, '$.sdkSessionId') AS conversation, seq FROM events WHERE session_id = :id AND type = 'session.init'
         UNION ALL SELECT anchor_sdk_session, seq FROM messages WHERE session_id = :id
         UNION ALL SELECT conversation, 9e15 FROM conversations WHERE session_id = :id
         UNION ALL SELECT undo_chain_sdk_session, 9e15 FROM sessions WHERE id = :id
         UNION ALL SELECT undo_sdk_session, 9e15 FROM sessions WHERE id = :id
         UNION ALL SELECT chain_sdk_session, 9e15 FROM sessions WHERE id = :id
         UNION ALL SELECT sdk_session_id, 9e15 FROM sessions WHERE id = :id
         ORDER BY seq`,
      )
      .all({ id })
    return [...new Set(rows.flatMap(({ conversation }) => (typeof conversation === 'string' && conversation ? [conversation] : [])))]
  }

  /** The host of OpenRouter where the conversation ran while that was a custom endpoint of Codex, or null. */
  openRouterHostOf(conversation: string): string | null {
    const row = this.db
      .prepare('SELECT openrouter_host AS host FROM conversations WHERE conversation = ? AND openrouter_host IS NOT NULL')
      .get(conversation)
    return typeof row?.host === 'string' ? row.host : null
  }

  /**
   * Once for a database, at the first start with OpenRouter as a provider: marks the chats that ran there as a custom endpoint before the store
   * kept that (`addConversation`). They are those whose last model has a company in its name (`z-ai/glm-5.4`). `host`: where they ran; null
   * while another custom endpoint is in use, so such a model is one of that endpoint, and its chats go on there.
   */
  settleOldEndpoint(host: string | null): void {
    if (this.db.prepare('PRAGMA user_version').get()?.user_version !== 0) return
    if (host !== null) this.markOpenRouterChats(host)
    this.db.exec('PRAGMA user_version = 1')
  }

  private markOpenRouterChats(host: string): void {
    const chats = this.db
      .prepare(
        `SELECT session_id AS id, json_extract(payload, '$.model') AS model, MAX(seq) FROM events WHERE type = 'session.init' GROUP BY session_id`,
      )
      .all() as { id: string; model: string | null }[]
    for (const { id, model } of chats)
      if (model?.includes('/'))
        for (const conversation of this.conversationsOf(id))
          if (conversation.startsWith('codex:')) this.addConversation(id, conversation, host)
  }

  /** Deletes the session and everything stored for it: its event log, its messages and its requests. */
  deleteSession(id: string): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of ['events', 'messages', 'conversations', 'requests', 'custom_answers'])
        this.db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(id)
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (err) {
      // A full disk has ended the transaction already, and a second end would hide the reason.
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw err
    }
    this.listeners.delete(id)
  }

  getLastCost(id: string): number {
    return (this.db.prepare('SELECT last_cost FROM sessions WHERE id = ?').get(id)?.last_cost as number) ?? 0
  }

  setLastCost(id: string, cost: number): void {
    this.db.prepare('UPDATE sessions SET last_cost = ? WHERE id = ?').run(cost, id)
  }

  // ---- event log

  /** Appends a persisted event with the next gapless per-session seq and fans it out. */
  append(sessionId: string, type: string, payload: Record<string, unknown>): PersistedEvent {
    const ts = this.ts()
    this.db.exec('BEGIN IMMEDIATE')
    let seq: number
    try {
      const row = this.db
        .prepare('UPDATE sessions SET last_seq = last_seq + 1, updated_at = ? WHERE id = ? RETURNING last_seq')
        .get(ts, sessionId)
      if (!row) throw new Error(`unknown session ${sessionId}`)
      seq = row.last_seq as number
      this.db
        .prepare('INSERT INTO events (session_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)')
        .run(sessionId, seq, ts, type, JSON.stringify(payload))
      this.db.exec('COMMIT')
    } catch (err) {
      // A full disk has ended the transaction already, and a second end would hide the reason.
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw err
    }
    const event: PersistedEvent = { seq, sessionId, ts, type, payload }
    this.fanOut(event)
    for (const fn of this.anyListeners) fn(event)
    return event
  }

  /** Publishes a live-only event (seq null). Never stored, never replayed. */
  publishEphemeral(sessionId: string, type: string, payload: Record<string, unknown>): void {
    this.fanOut({ seq: null, sessionId, ts: this.ts(), type, payload })
  }

  private fanOut(event: AgentEvent): void {
    const set = this.listeners.get(event.sessionId)
    if (!set) return
    for (const fn of set) {
      try {
        fn(event)
      } catch {
        // a broken subscriber must not break the turn
      }
    }
  }

  /** The highest `revision` among this session's events of `type` whose payload has this `reportId`; 0 when none. */
  latestRevision(sessionId: string, type: string, reportId: string): number {
    const row = this.db
      .prepare(
        `SELECT MAX(json_extract(payload, '$.revision')) AS rev FROM events
         WHERE session_id = ? AND type = ? AND json_extract(payload, '$.reportId') = ?`,
      )
      .get(sessionId, type, reportId)
    return (row?.rev as number | null) ?? 0
  }

  /** The newest persisted event of `type` in the session; null when it has none. */
  lastEvent(sessionId: string, type: string): PersistedEvent | null {
    const row = this.db.prepare('SELECT * FROM events WHERE session_id = ? AND type = ? ORDER BY seq DESC LIMIT 1').get(sessionId, type)
    return row ? toEvent(row) : null
  }

  /** Whether a person wrote the first message of the chat; false for a chat with no message. */
  startedByPerson(sessionId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT json_extract(payload, '$.fromApp') AS app FROM events WHERE session_id = ? AND type = 'user.message' ORDER BY seq LIMIT 1`,
      )
      .get(sessionId)
    return row !== undefined && row.app === null
  }

  /** Whether any message of the chat came from an app (app-chats.ts). */
  hasMessageFromApp(sessionId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM events WHERE session_id = ? AND type = 'user.message' AND json_extract(payload, '$.fromApp') IS NOT NULL LIMIT 1`,
      )
      .get(sessionId)
    return row !== undefined
  }

  /**
   * The words that the chat's turn follows, as `personOfTurn` of the hosted version has them: the last message or, later than that, an
   * answer to a question, what to change in a plan, or why a call was denied. An Allow, an approved plan and a Deny with no words do
   * not count, nor does a card that closed by itself. With `toolUseId`, of a call that got a card: the words when that card opened, so
   * the call acts for the person that its card names, whatever is said on another card meanwhile.
   */
  lastWords(sessionId: string, toolUseId?: string): { seq: number; person: string | null } | null {
    const card = toolUseId
      ? this.db
          .prepare(
            `SELECT seq FROM events WHERE session_id = ? AND type = 'request.opened' AND json_extract(payload, '$.toolUseId') = ? ORDER BY seq DESC LIMIT 1`,
          )
          .get(sessionId, toolUseId)
      : undefined
    const row = this.db
      .prepare(
        `SELECT seq, COALESCE(json_extract(payload, '$.userEmail'), json_extract(payload, '$.resolvedBy')) AS person FROM events
         WHERE session_id = ? AND seq < ? AND (type = 'user.message' OR (type = 'request.resolved' AND (
           json_extract(payload, '$.resolution.answers') IS NOT NULL
           OR (json_extract(payload, '$.resolution.decision') = 'reject' AND json_extract(payload, '$.resolution.feedback') <> '')
           OR (json_extract(payload, '$.resolution.decision') = 'deny' AND json_extract(payload, '$.resolution.message') <> ''))))
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(sessionId, card ? Number(card.seq) : Number.MAX_SAFE_INTEGER)
    return row ? { seq: Number(row.seq), person: typeof row.person === 'string' && row.person ? row.person : null } : null
  }

  /** The person's own MCP servers whose answers this chat has (custom-mcp.ts). */
  customAnswers(sessionId: string): string[] {
    return this.db
      .prepare('SELECT server FROM custom_answers WHERE session_id = ?')
      .all(sessionId)
      .map((row) => String(row.server))
  }

  addCustomAnswer(sessionId: string, server: string): void {
    this.db.prepare('INSERT OR IGNORE INTO custom_answers (session_id, server) VALUES (?, ?)').run(sessionId, server)
  }

  eventsAfter(sessionId: string, after: number, limit = 500): PersistedEvent[] {
    return this.db
      .prepare('SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(sessionId, after, limit)
      .map(toEvent)
  }

  subscribe(sessionId: string, fn: EventListener): () => void {
    let set = this.listeners.get(sessionId)
    if (!set) this.listeners.set(sessionId, (set = new Set()))
    set.add(fn)
    return () => {
      set.delete(fn)
      if (set.size === 0) this.listeners.delete(sessionId)
    }
  }

  onPersisted(fn: (event: PersistedEvent) => void): void {
    this.anyListeners.add(fn)
  }

  // ---- message idempotency

  getMessageSeq(sessionId: string, messageId: string): number | null {
    const row = this.db.prepare('SELECT seq FROM messages WHERE session_id = ? AND message_id = ?').get(sessionId, messageId)
    return row ? (row.seq as number) : null
  }

  /** `anchor` is the point the message continued the conversation from; null when it is not known. */
  recordMessage(sessionId: string, messageId: string, seq: number, anchor: ChainPoint | null = null): void {
    this.db
      .prepare(
        'INSERT INTO messages (session_id, message_id, seq, anchor_known, anchor_sdk_session, anchor_uuid) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(sessionId, messageId, seq, anchor ? 1 : 0, anchor?.sdkSessionId ?? null, anchor?.uuid ?? null)
  }

  /** A user message: its seq and the point it continued from (null when it was recorded before rewinds existed). */
  getMessage(sessionId: string, messageId: string): { seq: number; anchor: ChainPoint | null } | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND message_id = ?').get(sessionId, messageId)
    if (!row) return null
    const anchor = row.anchor_known
      ? { sdkSessionId: (row.anchor_sdk_session as string | null) ?? null, uuid: (row.anchor_uuid as string | null) ?? null }
      : null
    return { seq: row.seq as number, anchor }
  }

  /** The same of the chat's last user message. */
  lastMessage(sessionId: string): { seq: number; anchor: ChainPoint | null } | null {
    const row = this.db.prepare('SELECT message_id FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT 1').get(sessionId)
    return row ? this.getMessage(sessionId, row.message_id as string) : null
  }

  /** True when a rewind cut the event at `seq` out of the chat (a `session.rewound` cut at or before it, appended after it). */
  wasRemoved(sessionId: string, seq: number): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM events WHERE session_id = ? AND type = 'session.rewound'
         AND seq > ? AND json_extract(payload, '$.seq') <= ? LIMIT 1`,
      )
      .get(sessionId, seq, seq)
    return row !== undefined
  }

  // ---- the conversation's chain (what a rewind goes back to)

  /**
   * Where the next message continues the conversation: the last entry the SDK reported, or the start when there is no
   * conversation yet. Null when it is not known: a session from before rewinds existed, until Madison next answers.
   */
  getChainPoint(sessionId: string): ChainPoint | null {
    const row = this.db.prepare('SELECT sdk_session_id, chain_sdk_session, chain_uuid FROM sessions WHERE id = ?').get(sessionId)
    if (!row) return null
    if (row.chain_uuid) return { sdkSessionId: (row.chain_sdk_session as string | null) ?? null, uuid: row.chain_uuid as string }
    return row.sdk_session_id ? null : CONVERSATION_START
  }

  setChainPoint(sessionId: string, point: ChainPoint): void {
    this.db.prepare('UPDATE sessions SET chain_sdk_session = ?, chain_uuid = ? WHERE id = ?').run(point.sdkSessionId, point.uuid, sessionId)
  }

  /**
   * A message was accepted: until Madison writes an entry after it, nobody knows where the conversation stands, so a
   * message sent next cannot be gone back to (it would drop this one from Madison's memory and leave it in the chat).
   */
  forgetChainPoint(sessionId: string): void {
    this.db.prepare('UPDATE sessions SET chain_sdk_session = NULL, chain_uuid = NULL WHERE id = ?').run(sessionId)
  }

  /**
   * Madison summarised the conversation (a compact boundary) while the event log stood at `seq`. A resume reads the
   * chain from the last boundary only, so a message at or before it cannot be gone back to.
   */
  setCompactedSeq(sessionId: string, seq: number): void {
    this.db.prepare('UPDATE sessions SET compacted_seq = MAX(compacted_seq, ?) WHERE id = ?').run(seq, sessionId)
  }

  getCompactedSeq(sessionId: string): number {
    return (this.db.prepare('SELECT compacted_seq FROM sessions WHERE id = ?').get(sessionId)?.compacted_seq as number | undefined) ?? 0
  }

  /** Before the first of one or more rewinds that no process has taken up yet: keep where the chat stood. */
  keepRewindUndo(sessionId: string): void {
    this.db
      .prepare(
        `UPDATE sessions SET undo_known = 1, undo_sdk_session = sdk_session_id, undo_chain_sdk_session = chain_sdk_session,
         undo_chain_uuid = chain_uuid WHERE id = ? AND undo_known = 0`,
      )
      .run(sessionId)
  }

  /** The fork failed: the chat goes back to where it stood before the rewind. False when there was nothing to undo. */
  undoRewind(sessionId: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE sessions SET sdk_session_id = undo_sdk_session, chain_sdk_session = undo_chain_sdk_session, chain_uuid = undo_chain_uuid,
         resume_at = NULL, undo_known = 0, undo_sdk_session = NULL, undo_chain_sdk_session = NULL, undo_chain_uuid = NULL
         WHERE id = ? AND undo_known = 1`,
      )
      .run(sessionId)
    return Number(result.changes) > 0
  }

  /** A process took the rewind up (or the conversation is gone): there is nothing left to undo. */
  forgetRewindUndo(sessionId: string): void {
    this.db
      .prepare(
        'UPDATE sessions SET undo_known = 0, undo_sdk_session = NULL, undo_chain_sdk_session = NULL, undo_chain_uuid = NULL WHERE id = ?',
      )
      .run(sessionId)
  }

  /** The entry the next process resumes at, forking the conversation there; null resumes the whole conversation. */
  getResumeAt(sessionId: string): string | null {
    return (this.db.prepare('SELECT resume_at FROM sessions WHERE id = ?').get(sessionId)?.resume_at as string | null) ?? null
  }

  setResumeAt(sessionId: string, uuid: string | null): void {
    this.db.prepare('UPDATE sessions SET resume_at = ? WHERE id = ?').run(uuid, sessionId)
  }

  // ---- callback cursor

  /** The app this session's events go to; null is the default app (`APP_CALLBACK_URL`). */
  getCallbackApp(sessionId: string): string | null {
    return (this.db.prepare('SELECT callback_app FROM sessions WHERE id = ?').get(sessionId)?.callback_app as string | null) ?? null
  }

  getAckedSeq(sessionId: string): number {
    return (this.db.prepare('SELECT acked_seq FROM sessions WHERE id = ?').get(sessionId)?.acked_seq as number) ?? 0
  }

  setAckedSeq(sessionId: string, seq: number): void {
    this.db.prepare('UPDATE sessions SET acked_seq = ? WHERE id = ?').run(seq, sessionId)
  }

  sessionsWithBacklog(): string[] {
    return this.db
      .prepare('SELECT id FROM sessions WHERE acked_seq < last_seq')
      .all()
      .map((r) => r.id as string)
  }

  // ---- requests

  insertRequest(sessionId: string, request: AgentRequest): void {
    this.db
      .prepare('INSERT INTO requests (request_id, session_id, kind, body) VALUES (?, ?, ?, ?)')
      .run(request.requestId, sessionId, request.kind, JSON.stringify(request))
  }

  getRequest(sessionId: string, requestId: string): { request: AgentRequest; open: boolean } | null {
    const row = this.db.prepare('SELECT * FROM requests WHERE request_id = ? AND session_id = ?').get(requestId, sessionId)
    return row ? { request: JSON.parse(row.body as string), open: row.open === 1 } : null
  }

  /** Marks a request resolved. Returns false when it was already resolved. */
  closeRequest(requestId: string): boolean {
    return this.db.prepare('UPDATE requests SET open = 0 WHERE request_id = ? AND open = 1').run(requestId).changes === 1
  }

  openRequests(sessionId: string): AgentRequest[] {
    return this.db
      .prepare('SELECT body FROM requests WHERE session_id = ? AND open = 1 ORDER BY rowid')
      .all(sessionId)
      .map((r) => JSON.parse(r.body as string))
  }

  // ---- jobs

  insertJob(input: { id: string; kind: string; params: Record<string, unknown>; callbackApp?: string | null }): Job {
    this.db
      .prepare(`INSERT INTO jobs (id, kind, params, status, created_at, callback_app) VALUES (?, ?, ?, 'queued', ?, ?)`)
      .run(input.id, input.kind, JSON.stringify(input.params), this.ts(), input.callbackApp ?? null)
    return this.getJob(input.id)!
  }

  /** The app this job reads its input from and reports to; null is the default app (`APP_CALLBACK_URL`). */
  getJobCallbackApp(id: string): string | null {
    return (this.db.prepare('SELECT callback_app FROM jobs WHERE id = ?').get(id)?.callback_app as string | null) ?? null
  }

  getJob(id: string): Job | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id)
    return row ? toJob(row) : null
  }

  listJobsByStatus(status: JobStatus): Job[] {
    return this.db.prepare('SELECT * FROM jobs WHERE status = ? ORDER BY created_at').all(status).map(toJob)
  }

  markJobRunning(id: string): void {
    this.db.prepare(`UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?`).run(this.ts(), id)
  }

  /** Back to the queue: the job waits for a Claude login and has not failed. */
  requeueJob(id: string): void {
    this.db.prepare(`UPDATE jobs SET status = 'queued', started_at = NULL WHERE id = ?`).run(id)
  }

  finishJob(
    id: string,
    outcome:
      | { result: Record<string, unknown>; costUsd: number | null }
      | { error: { code: string; message: string }; costUsd: number | null },
  ): void {
    const ok = 'result' in outcome
    this.db
      .prepare('UPDATE jobs SET status = ?, result = ?, error = ?, cost_usd = ?, finished_at = ? WHERE id = ?')
      .run(
        ok ? 'succeeded' : 'failed',
        ok ? JSON.stringify(outcome.result) : null,
        ok ? null : JSON.stringify(outcome.error),
        outcome.costUsd,
        this.ts(),
        id,
      )
  }

  jobsAwaitingCallback(): string[] {
    return this.db
      .prepare(`SELECT id FROM jobs WHERE callback_done = 0 AND status IN ('succeeded', 'failed') ORDER BY finished_at`)
      .all()
      .map((r) => r.id as string)
  }

  markJobCallbackDone(id: string): void {
    this.db.prepare('UPDATE jobs SET callback_done = 1 WHERE id = ?').run(id)
  }

  // ---- the ad changes that a person confirmed with one click (ad-change-batches.ts)

  adBatches(since: number): string[] {
    return this.db
      .prepare('SELECT record FROM ad_change_batches WHERE at >= ? ORDER BY at, rowid')
      .all(since)
      .map((r) => r.record as string)
  }

  keepAdBatch({ id, at, record }: { id: string; at: number; record: string }): void {
    this.db
      .prepare('INSERT INTO ad_change_batches (id, at, record) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET record = excluded.record')
      .run(id, at, record)
  }

  dropAdBatches(before: number): void {
    this.db.prepare('DELETE FROM ad_change_batches WHERE at < ?').run(before)
  }
}
