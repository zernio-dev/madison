// The Workspace Durable Object's own SQLite: each chat's events, runs, the Allow / Deny cards
// and the Allows that wait for their call, the saved CLI session record, and the agent service's small local store (it
// does not survive in the sandbox). Postgres keeps the rest.

import type { JobRunAnswer } from '../../../packages/core/madison/workspace-job-rpc.ts';
import type { ZernioSource } from '../../../packages/core/madison/workspace-chat-rpc.ts';
import type { BackupRecord, Provider, SqlLike } from './ports.ts';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, provider TEXT NOT NULL, cli_session TEXT, created_at INTEGER NOT NULL)',
  // Each chat's events, in madison-agentd's event format (seq per chat, from 1): the web app's chat stream replays and
  // relays them as they are (packages/core/madison/chat/contract.ts agentEventSchema).
  'CREATE TABLE IF NOT EXISTS events (chat_id TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (chat_id, seq))',
  `CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, status TEXT NOT NULL,
     started_at INTEGER NOT NULL, ended_at INTEGER, note TEXT)`,
  `CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, run_id TEXT NOT NULL, tool_name TEXT NOT NULL,
     input TEXT NOT NULL, call_key TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL, answered_by TEXT, answer TEXT, resumed INTEGER NOT NULL DEFAULT 0)`,
  // What the agent of a chat must read before the next prompt, until the chat's saved session has it. `text`: the answers on
  // its cards with what to do now, or that nobody answered. `answer`: the same answers without an order. `facts`: what
  // happened after them (they are done with, an allowed call was let through: `sent`), so that no crash makes it unknown.
  `CREATE TABLE IF NOT EXISTS carry (chat_id TEXT PRIMARY KEY, text TEXT NOT NULL, answer TEXT, facts TEXT NOT NULL DEFAULT '',
     sent INTEGER NOT NULL DEFAULT 0)`,
  'CREATE INDEX IF NOT EXISTS cards_chat ON cards (chat_id, status)',
  'CREATE TABLE IF NOT EXISTS approvals (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, call_key TEXT NOT NULL, at INTEGER NOT NULL)',
  // Each job that started, and its answer once it ended (JSON; null while it runs): a step the Workflow runs again gets
  // the same answer, and the agent never runs a job twice.
  'CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, answer TEXT, started_at INTEGER NOT NULL)',
  // Each chat's own saved HOME (its CLI's session files), and the session in it. `session` null: this copy is not restored (it misses a
  // turn, or it could not be restored) and stays until the chat's next save replaces it. `seq`: the chat's last event when it was saved.
  // `behind`: a turn of the chat started after it. `told`: the person knows that no copy is kept. `refused`: a model may have refused
  // an image up to this event. `unproven`: the session holds images that no model has answered on yet.
  `CREATE TABLE IF NOT EXISTS homes (chat_id TEXT PRIMARY KEY, record TEXT, session TEXT, size INTEGER NOT NULL DEFAULT 0,
     seq INTEGER NOT NULL DEFAULT 0, behind INTEGER NOT NULL DEFAULT 0, told INTEGER NOT NULL DEFAULT 0,
     refused INTEGER NOT NULL DEFAULT 0, unproven INTEGER NOT NULL DEFAULT 0)`,
  // Copies of `homes` that a newer save replaced, or whose chat was deleted for good, and new ones that are not kept: to remove from the
  // storage, at `at` at the earliest.
  'CREATE TABLE IF NOT EXISTS home_deletes (id TEXT PRIMARY KEY, record TEXT NOT NULL, at INTEGER NOT NULL)',
  // The HOME that all chats shared before each had its own, and the sessions in it. Nothing restores it, and it is kept.
  'CREATE TABLE IF NOT EXISTS shared_homes (id INTEGER PRIMARY KEY AUTOINCREMENT, record TEXT, sessions TEXT NOT NULL, at INTEGER NOT NULL)',
  // The bytes of images that the CLI session of each chat holds: a model call sends them all.
  'CREATE TABLE IF NOT EXISTS chat_image_bytes (chat_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL)',
  // The chats in plan mode. A chat can be here before its first message.
  'CREATE TABLE IF NOT EXISTS plan_chats (chat_id TEXT PRIMARY KEY)',
  // The chats with a provider and a model of their own (`model` null: the provider's default). A chat can be here before its first message.
  // `turn`: what its last message ran on, for the runs that go on from a card: `workspace` (the workspace's model) or `own`, then `turn_model`.
  `CREATE TABLE IF NOT EXISTS chat_models (chat_id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT, turn TEXT NOT NULL DEFAULT 'workspace',
     turn_model TEXT)`,
  // The chats whose message waits for a sandbox, the lowest `ord` first. `seq`: the event of that message. `counted`: the limiter counted
  // its turn already. `shown`: the place in the line that the chat was told.
  `CREATE TABLE IF NOT EXISTS line (chat_id TEXT PRIMARY KEY, ord INTEGER NOT NULL, seq INTEGER NOT NULL, counted INTEGER NOT NULL DEFAULT 0,
     shown INTEGER NOT NULL DEFAULT 0)`,
  // The ad changes each chat staged in Zernio (the outbound hook read their ids from Zernio's answers): the chat's Ads
  // tab lists them, and only they can be decided from it.
  'CREATE TABLE IF NOT EXISTS ad_changes (chat_id TEXT NOT NULL, change_id TEXT NOT NULL, staged_at INTEGER NOT NULL, PRIMARY KEY (chat_id, change_id))',
  // The Zernio workspace of each staged ad change, and since when its login or key was in use. None for a change of before this table.
  'CREATE TABLE IF NOT EXISTS ad_change_sources (change_id TEXT PRIMARY KEY, zernio_workspace TEXT, since TEXT NOT NULL)',
  // The staged ad changes that an owner decided here: the other chats need not ask Zernio for them any more.
  'CREATE TABLE IF NOT EXISTS decided_ad_changes (change_id TEXT PRIMARY KEY)',
  // The ad changes that an owner confirmed with one click, while Madison sends them (apps/server/src/ad-change-batches.ts).
  'CREATE TABLE IF NOT EXISTS ad_change_batches (id TEXT PRIMARY KEY, at INTEGER NOT NULL, record TEXT NOT NULL)',
];

const TALK = new Set(['user.message', 'assistant.message', 'tool.result', 'request.opened', 'request.resolved', 'session.rewound']);

export type CardStatus = 'waiting' | 'allowed' | 'denied' | 'expired';
export type Card = {
  id: string;
  chatId: string;
  runId: string;
  toolName: string;
  input: Record<string, unknown>;
  callKey: string;
  message: string;
  status: CardStatus;
  createdAt: number;
  expiresAt: number;
  answer: string | null;
  resumed: boolean;
};
/** A chat whose message waits for a sandbox. */
export type Waiting = { chatId: string; seq: number; counted: boolean; shown: number };
/** One stored event of a chat, as madison-agentd sends it (`sessionId` is the chat's id). */
export type ChatEvent = { seq: number; sessionId: string; ts: string; type: string; payload: Record<string, unknown> };
export type RunStatus = 'running' | 'parked' | 'done' | 'failed' | 'stopped';

const s = (v: unknown): string => String(v ?? '');
const n = (v: unknown): number => Number(v ?? 0);

const cardOf = (r: Record<string, unknown>): Card => ({
  id: s(r.id),
  chatId: s(r.chat_id),
  runId: s(r.run_id),
  toolName: s(r.tool_name),
  input: JSON.parse(s(r.input)) as Record<string, unknown>,
  callKey: s(r.call_key),
  message: s(r.message),
  status: s(r.status) as CardStatus,
  createdAt: n(r.created_at),
  expiresAt: n(r.expires_at),
  answer: r.answer === null || r.answer === undefined ? null : s(r.answer),
  resumed: n(r.resumed) === 1,
});

/** Where `meta` keeps which note the saved session of a chat heard last. */
const heardIn = (chatId: string): string => `heard_note:${chatId}`;

/** The most text of facts a chat carries, when its session cannot be saved for many turns. */
const MAX_FACTS = 20_000;

/** Of a message in `events`: no notice says that it was refused (`refuseMessage` in workspace.ts). A turn can start from an answered card after one. */
const WAS_READ = `NOT EXISTS (SELECT 1 FROM events r WHERE r.chat_id = events.chat_id AND r.seq > events.seq AND r.type = 'error'
  AND json_extract(r.payload, '$.refused') = events.seq)`;

export class Store {
  private sql: SqlLike;

  constructor(sql: SqlLike) {
    this.sql = sql;
    for (const statement of SCHEMA) sql.exec(statement);
  }

  meta(key: string): string | null {
    const row = this.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0];
    return row ? s(row.value) : null;
  }
  setMeta(key: string, value: string | null): void {
    if (value === null) this.sql.exec('DELETE FROM meta WHERE key = ?', key);
    else this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  /** The chat's saved HOME, as DirectoryBackup returned it; null when there is none to restore. */
  home(chatId: string): BackupRecord | null {
    const row = this.sql.exec('SELECT record FROM homes WHERE chat_id = ? AND session IS NOT NULL', chatId).toArray()[0];
    return row?.record ? (JSON.parse(s(row.record)) as BackupRecord) : null;
  }
  /**
   * A run ended and the chat's HOME is saved: the chat goes on in `session`, which holds these images more. The copy before goes. `heard`: the
   * message with the app's note that this session heard last, null for none; not given, it is that of the copy before.
   */
  setHome(
    chatId: string,
    home: { record: BackupRecord; session: string; imageBytes: number; unproven: boolean; heard?: number | null },
    at: number,
  ): void {
    const heard = home.heard === undefined ? this.heardNote(chatId) : home.heard;
    this.setMeta(heardIn(chatId), heard === null ? null : JSON.stringify({ copy: home.record.id, seq: heard }));
    this.dropHome(chatId, at, home.record.id);
    this.sql.exec(
      `INSERT INTO homes (chat_id, record, session, size, unproven, seq) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) FROM events WHERE chat_id = ?))
       ON CONFLICT (chat_id) DO UPDATE SET record = excluded.record, session = excluded.session, size = excluded.size, seq = excluded.seq,
         unproven = excluded.unproven, behind = 0, told = 0`,
      chatId,
      JSON.stringify(home.record),
      home.session,
      home.record.size,
      home.unproven ? 1 : 0,
      chatId,
    );
    if (home.imageBytes > 0) this.addImageBytes(chatId, home.imageBytes);
  }
  /**
   * The message whose note (of the app) the chat's saved session heard last; null for none. It counts for that one copy only: a version of
   * this code that does not know it can have saved another one meanwhile.
   */
  heardNote(chatId: string): number | null {
    const known = this.meta(heardIn(chatId));
    const { copy, seq } = known ? (JSON.parse(known) as { copy: string; seq: number }) : { copy: null, seq: 0 };
    return copy !== null && this.home(chatId)?.id === copy ? seq : null;
  }
  /** The chat's copy stays, and is not restored any more: its next run starts a new CLI session, which has none of its images. */
  retireHome(chatId: string): void {
    this.sql.exec('UPDATE homes SET session = NULL WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM chat_image_bytes WHERE chat_id = ?', chatId);
  }
  /** The CLI of a turn starts: the chat's copy misses that turn until a newer one is saved, also when this object is cut off meanwhile. */
  turnStarts(chatId: string): void {
    this.sql.exec('UPDATE homes SET behind = 1 WHERE chat_id = ?', chatId);
  }
  /** True the first time since the chat's last save: the person reads only once that its files are not kept. */
  tellNotKept(chatId: string): boolean {
    if (this.sql.exec('SELECT told FROM homes WHERE chat_id = ? AND told = 1', chatId).toArray().length > 0) return false;
    this.sql.exec('INSERT INTO homes (chat_id, told) VALUES (?, 1) ON CONFLICT (chat_id) DO UPDATE SET told = 1', chatId);
    return true;
  }
  /** No new CLI session of the chat gets an image from before now: the model may have refused one of them. */
  refuseImages(chatId: string): void {
    this.sql.exec(
      `INSERT INTO homes (chat_id, refused) VALUES (?, (SELECT COALESCE(MAX(seq), 0) FROM events WHERE chat_id = ?))
       ON CONFLICT (chat_id) DO UPDATE SET refused = excluded.refused`,
      chatId,
      chatId,
    );
  }
  /** Whether the chat's saved session holds images that no model has answered on yet. */
  imagesUnproven(chatId: string): boolean {
    return this.sql.exec('SELECT 1 FROM homes WHERE chat_id = ? AND unproven = 1', chatId).toArray().length > 0;
  }
  /** The seq up to which `refuseImages` counts; 0 for a chat with none. */
  imagesRefusedTo(chatId: string): number {
    return n(this.sql.exec('SELECT refused FROM homes WHERE chat_id = ?', chatId).toArray()[0]?.refused ?? 0);
  }
  /** The bytes of the saved HOMEs of all chats but this one. */
  homesSize(exceptChatId: string): number {
    return n(this.sql.exec('SELECT COALESCE(SUM(size), 0) AS size FROM homes WHERE chat_id <> ?', exceptChatId).toArray()[0]?.size);
  }
  /** The chat's copy, unless it is `keep`, goes on the list of what to remove. */
  private dropHome(chatId: string, at: number, keep: string | null = null): void {
    const row = this.sql.exec('SELECT record FROM homes WHERE chat_id = ?', chatId).toArray()[0];
    const record = row?.record ? (JSON.parse(s(row.record)) as BackupRecord) : null;
    if (record && record.id !== keep) this.addHomeDelete(record, at);
  }
  /** A copy that a chat had in `homes`, or that was made for it, is to be removed from the storage. */
  addHomeDelete(record: BackupRecord, at: number): void {
    this.sql.exec('INSERT OR REPLACE INTO home_deletes (id, record, at) VALUES (?, ?, ?)', record.id, JSON.stringify(record), at);
  }
  /** The copies to remove now. They stay on the list, for `retryAt`, until `homeDeleted`. */
  takeHomeDeletes(due: number, retryAt: number): BackupRecord[] {
    const rows = this.sql.exec('SELECT record FROM home_deletes WHERE at <= ? ORDER BY at', due).toArray();
    this.sql.exec('UPDATE home_deletes SET at = ? WHERE at <= ?', retryAt, due);
    return rows.map((row) => JSON.parse(s(row.record)) as BackupRecord);
  }
  /** The ids of the copies that this object knows: those of its chats, and those on the list of what to remove. */
  knownHomes(): { kept: Set<string>; toRemove: Set<string> } {
    const kept = this.sql.exec('SELECT record FROM homes WHERE record IS NOT NULL').toArray();
    const toRemove = this.sql.exec('SELECT id FROM home_deletes').toArray();
    return {
      kept: new Set(kept.map((row) => (JSON.parse(s(row.record)) as BackupRecord).id)),
      toRemove: new Set(toRemove.map((row) => s(row.id))),
    };
  }
  homeDeleted(id: string): void {
    this.sql.exec('DELETE FROM home_deletes WHERE id = ?', id);
  }
  nextHomeDelete(): number | null {
    const at = this.sql.exec('SELECT MIN(at) AS at FROM home_deletes').toArray()[0]?.at;
    return at === null || at === undefined ? null : n(at);
  }
  /**
   * The HOME that all chats shared (`home_backup` and `chats.cli_session`, of the version before `homes`, also when that version ran again
   * for a while): its record and its sessions move to a place that no run reads, and each chat starts a new CLI session. The chats' own
   * copies can miss what the older version did, so none of them is restored either. Nothing is deleted.
   */
  retireSharedHome(at: number): boolean {
    const record = this.meta('home_backup');
    const sessions = this.sql.exec('SELECT id, cli_session FROM chats WHERE cli_session IS NOT NULL ORDER BY created_at').toArray();
    if (record === null && sessions.length === 0) return false;
    this.sql.exec(
      'INSERT INTO shared_homes (record, sessions, at) VALUES (?, ?, ?)',
      record,
      JSON.stringify(Object.fromEntries(sessions.map((row) => [s(row.id), s(row.cli_session)]))),
      at,
    );
    this.sql.exec('DELETE FROM chat_image_bytes');
    this.sql.exec('UPDATE homes SET session = NULL');
    this.sql.exec('UPDATE chats SET cli_session = NULL');
    this.setMeta('home_backup', null);
    return true;
  }

  /**
   * When this object starts: a copy that misses a turn is not restored. Its turn was cut off, or an older version of this code, which does
   * not know `homes`, worked in the chat or cut it after the copy, or deleted the chat for good. Nothing is deleted here: a chat that is
   * not in the list is no proof that a person deleted it. Only `purgeChat` puts a chat's copy on the list of what to remove. A message that
   * waits in the line is no turn yet: the copy misses nothing.
   */
  checkHomes(): void {
    const behind = this.sql
      .exec(
        `SELECT chat_id FROM homes h WHERE session IS NOT NULL AND (behind = 1 OR chat_id NOT IN (SELECT id FROM chats) OR EXISTS
           (SELECT 1 FROM events e WHERE e.chat_id = h.chat_id AND e.seq > h.seq AND e.type IN ('user.message', 'assistant.message', 'session.rewound')
              AND NOT EXISTS (SELECT 1 FROM line l WHERE l.chat_id = e.chat_id AND l.seq = e.seq)))`,
      )
      .toArray();
    for (const row of behind) this.retireHome(s(row.chat_id));
  }

  /** The chats that wait for a sandbox, the next one first. */
  line(): Waiting[] {
    return this.sql
      .exec('SELECT chat_id, seq, counted, shown FROM line ORDER BY ord')
      .toArray()
      .map((r) => ({ chatId: s(r.chat_id), seq: n(r.seq), counted: n(r.counted) === 1, shown: n(r.shown) }));
  }
  inLine(chatId: string): boolean {
    return this.sql.exec('SELECT 1 FROM line WHERE chat_id = ?', chatId).toArray().length > 0;
  }
  /** The chat's message `seq` waits: at the end of the line, or first (`first`: it had its place already). */
  joinLine(chatId: string, message: { seq: number; counted: boolean; first?: boolean }): void {
    this.sql.exec(
      `INSERT INTO line (chat_id, seq, counted, ord) VALUES (?, ?, ?, (SELECT ${message.first ? 'COALESCE(MIN(ord), 1) - 1' : 'COALESCE(MAX(ord), 0) + 1'} FROM line))`,
      chatId,
      message.seq,
      message.counted ? 1 : 0,
    );
  }
  /** The limiter counted the turn of this waiting message. */
  countedInLine(chatId: string, seq: number): void {
    this.sql.exec('UPDATE line SET counted = 1 WHERE chat_id = ? AND seq = ?', chatId, seq);
  }
  shownInLine(chatId: string, place: number): void {
    this.sql.exec('UPDATE line SET shown = ? WHERE chat_id = ?', place, chatId);
  }
  /**
   * The chat waits no more; false when it did not. `unread`: its message does not run, and no CLI had it, so the chat's saved session misses
   * no turn by it (`checkHomes`).
   */
  leaveLine(chatId: string, unread = false): boolean {
    const row = this.sql.exec('SELECT seq FROM line WHERE chat_id = ?', chatId).toArray()[0];
    if (!row) return false;
    if (unread) this.sql.exec('UPDATE homes SET seq = MAX(seq, ?) WHERE chat_id = ? AND session IS NOT NULL', n(row.seq), chatId);
    this.sql.exec('DELETE FROM line WHERE chat_id = ?', chatId);
    return true;
  }
  /** Whether this message is still the last thing that a person did in the chat: an older version of this code does not know the line. */
  isLastMessage(chatId: string, seq: number): boolean {
    const last = this.sql
      .exec("SELECT MAX(seq) AS seq FROM events WHERE chat_id = ? AND type IN ('user.message', 'session.rewound')", chatId)
      .toArray()[0];
    return n(last?.seq) === seq;
  }

  kvGet(key: string): string | null {
    const row = this.sql.exec('SELECT value FROM kv WHERE key = ?', key).toArray()[0];
    return row ? s(row.value) : null;
  }
  kvPut(key: string, value: string | null): void {
    if (value === null) this.sql.exec('DELETE FROM kv WHERE key = ?', key);
    else this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  chat(id: string): { provider: Provider; cliSession: string | null } | null {
    // Not `chats.cli_session`: that is the older version's, for the HOME that all chats shared.
    const row = this.sql
      .exec('SELECT c.provider, h.session FROM chats c LEFT JOIN homes h ON h.chat_id = c.id WHERE c.id = ?', id)
      .toArray()[0];
    return row ? { provider: s(row.provider) as Provider, cliSession: row.session ? s(row.session) : null } : null;
  }
  addChat(id: string, provider: Provider, at: number): void {
    this.sql.exec(
      'INSERT INTO chats (id, provider, cli_session, created_at) VALUES (?, ?, NULL, ?) ON CONFLICT (id) DO NOTHING',
      id,
      provider,
      at,
    );
  }
  /** The chat's next run starts a new CLI session: what was for the old one goes (its images, answers and Allows). */
  startOver(chatId: string): void {
    this.retireHome(chatId);
    this.dropCarry(chatId);
    this.dropApprovals(chatId);
  }

  /** Appends an event to the chat's log; its seq is the next of that chat. */
  addEvent(chatId: string, type: string, payload: Record<string, unknown>, at: number): ChatEvent {
    const seq = n(this.sql.exec('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM events WHERE chat_id = ?', chatId).toArray()[0]?.seq);
    this.sql.exec(
      'INSERT INTO events (chat_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)',
      chatId,
      seq,
      at,
      type,
      JSON.stringify(payload),
    );
    return { seq, sessionId: chatId, ts: new Date(at).toISOString(), type, payload };
  }
  /** The chat's events after `after`, oldest first, at most `limit`. */
  eventsAfter(chatId: string, after: number, limit: number): ChatEvent[] {
    return this.sql
      .exec('SELECT seq, ts, type, payload FROM events WHERE chat_id = ? AND seq > ? ORDER BY seq LIMIT ?', chatId, after, limit)
      .toArray()
      .map((r) => ({
        seq: n(r.seq),
        sessionId: chatId,
        ts: new Date(n(r.ts)).toISOString(),
        type: s(r.type),
        payload: JSON.parse(s(r.payload)) as Record<string, unknown>,
      }));
  }
  /** What people and Madison said in the chat, and its cuts, in small steps. */
  *talk(chatId: string): Generator<ChatEvent> {
    for (let last = 0; ;) {
      const events = this.eventsAfter(chatId, last, 100);
      if (events.length === 0) return;
      for (const event of events) if (TALK.has(event.type)) yield event;
      last = events.at(-1)!.seq;
    }
  }
  /** The plain lines (`info`) that the chat shows, newest first: not one that an edit of a message cut away. */
  infos(chatId: string): string[] {
    return this.sql
      .exec(
        `SELECT payload FROM events e WHERE chat_id = ? AND type = 'error' AND json_extract(payload, '$.info') = 1
         AND NOT EXISTS (SELECT 1 FROM events r WHERE r.chat_id = e.chat_id AND r.type = 'session.rewound' AND r.seq > e.seq
           AND json_extract(r.payload, '$.seq') <= e.seq) ORDER BY seq DESC LIMIT 200`,
        chatId,
      )
      .toArray()
      .map((r) => String((JSON.parse(s(r.payload)) as { message?: unknown }).message));
  }
  /**
   * The messages of a chat, each with its first signs only, and the ends of its turns, oldest first: from the last message that starts
   * with `start`, or all when it has none. At most the last 1,000.
   */
  turnsFrom(chatId: string, start: string): Array<{ seq: number; type: string; payload: Record<string, unknown> }> {
    return this.sql
      .exec(
        `SELECT seq, type, CASE type WHEN 'user.message' THEN json_object('text', substr(json_extract(payload, '$.text'), 1, 40)) ELSE payload END AS payload
         FROM events WHERE chat_id = ? AND type IN ('user.message', 'turn.completed') AND seq >= COALESCE((SELECT MAX(seq) FROM events
         WHERE chat_id = ? AND type = 'user.message' AND substr(json_extract(payload, '$.text'), 1, ?) = ?), 0) ORDER BY seq DESC LIMIT 1000`,
        chatId,
        chatId,
        start.length,
        start,
      )
      .toArray()
      .map((r) => ({ seq: Number(r.seq), type: s(r.type), payload: JSON.parse(s(r.payload)) as Record<string, unknown> }))
      .reverse();
  }
  /** The chat's last events of these types, oldest first, at most `limit`; with `upTo`, the last ones up to that place in the chat. */
  lastEvents(
    chatId: string,
    types: readonly string[],
    limit: number,
    upTo: number = Number.MAX_SAFE_INTEGER,
  ): Array<{ seq: number; type: string; payload: Record<string, unknown> }> {
    return this.sql
      .exec(
        `SELECT seq, type, payload FROM events WHERE chat_id = ? AND type IN (${types.map(() => '?').join(', ')}) AND seq <= ? ORDER BY seq DESC LIMIT ?`,
        chatId,
        ...types,
        upTo,
        limit,
      )
      .toArray()
      .map((r) => ({ seq: Number(r.seq), type: s(r.type), payload: JSON.parse(s(r.payload)) as Record<string, unknown> }))
      .reverse();
  }
  /** Keeps a change the chat staged; one already kept stays as it is. */
  addAdChange(chatId: string, changeId: string, at: number, source: ZernioSource | null): void {
    // Not for a change that is there already: nobody wrote down what it was staged with, and now says nothing about then.
    const known = this.sql.exec('SELECT 1 AS known FROM ad_changes WHERE change_id = ?', changeId).toArray().length > 0;
    if (source && !known)
      this.sql.exec(
        'INSERT OR IGNORE INTO ad_change_sources (change_id, zernio_workspace, since) VALUES (?, ?, ?)',
        changeId,
        source.zernioWorkspaceId,
        source.since,
      );
    this.sql.exec('INSERT OR IGNORE INTO ad_changes (chat_id, change_id, staged_at) VALUES (?, ?, ?)', chatId, changeId, at);
  }
  /** When this chat staged the change, and with which login or key. Null when it staged no such change. */
  adChange(chatId: string, changeId: string): { stagedAt: number; source: ZernioSource | null } | null {
    const [row] = this.sql
      .exec(
        `SELECT a.staged_at AS staged_at, f.zernio_workspace AS zernio_workspace, f.since AS since
           FROM ad_changes a LEFT JOIN ad_change_sources f ON f.change_id = a.change_id WHERE a.chat_id = ? AND a.change_id = ?`,
        chatId,
        changeId,
      )
      .toArray();
    if (!row) return null;
    const zernioWorkspaceId = row.zernio_workspace === null ? null : s(row.zernio_workspace);
    return { stagedAt: Number(row.staged_at), source: row.since === null ? null : { zernioWorkspaceId, since: s(row.since) } };
  }
  adChangeDecided(changeId: string): void {
    this.sql.exec('INSERT OR IGNORE INTO decided_ad_changes (change_id) VALUES (?)', changeId);
  }
  adBatches(since: number): string[] {
    return this.sql
      .exec('SELECT record FROM ad_change_batches WHERE at >= ? ORDER BY at, rowid', since)
      .toArray()
      .map((r) => s(r.record));
  }
  keepAdBatch({ id, at, record }: { id: string; at: number; record: string }): void {
    this.sql.exec(
      'INSERT INTO ad_change_batches (id, at, record) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET record = excluded.record',
      id,
      at,
      record,
    );
  }
  dropAdBatches(before: number): void {
    this.sql.exec('DELETE FROM ad_change_batches WHERE at < ?', before);
  }
  /** The changes that the other chats staged since `since` and that nobody decided here, newest first. */
  adChangesOfOthers(chatId: string, since: number): { chatId: string; changeId: string }[] {
    return this.sql
      .exec(
        `SELECT chat_id, change_id FROM ad_changes WHERE chat_id <> ? AND staged_at >= ?
           AND change_id NOT IN (SELECT change_id FROM decided_ad_changes) ORDER BY staged_at DESC, change_id`,
        chatId,
        since,
      )
      .toArray()
      .map((r) => ({ chatId: s(r.chat_id), changeId: s(r.change_id) }));
  }
  /** The ids of the changes a chat staged, newest first. */
  adChangeIds(chatId: string): string[] {
    return this.sql
      .exec('SELECT change_id FROM ad_changes WHERE chat_id = ? ORDER BY staged_at DESC, change_id', chatId)
      .toArray()
      .map((r) => s(r.change_id));
  }
  planMode(chatId: string): boolean {
    return this.sql.exec('SELECT 1 AS is_on FROM plan_chats WHERE chat_id = ?', chatId).toArray().length > 0;
  }
  setPlanMode(chatId: string, on: boolean): void {
    this.sql.exec(on ? 'INSERT OR IGNORE INTO plan_chats (chat_id) VALUES (?)' : 'DELETE FROM plan_chats WHERE chat_id = ?', chatId);
  }

  /** The provider and the model that a person chose for this chat; null when it follows the workspace. Not of another provider than it runs on. */
  chatModel(chatId: string): { provider: Provider; model: string | null } | null {
    const row = this.sql
      .exec(
        `SELECT m.provider, m.model FROM chat_models m LEFT JOIN chats c ON c.id = m.chat_id
         WHERE m.chat_id = ? AND (c.provider IS NULL OR c.provider = m.provider)`,
        chatId,
      )
      .toArray()[0];
    return row ? { provider: s(row.provider) as Provider, model: row.model === null ? null : s(row.model) } : null;
  }
  setChatModel(chatId: string, provider: Provider, model: string | null): void {
    this.sql.exec(
      `INSERT INTO chat_models (chat_id, provider, model) VALUES (?, ?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET provider = excluded.provider, model = excluded.model`,
      chatId,
      provider,
      model,
    );
  }
  /** The chat follows the workspace again. It keeps the provider that it started on. */
  dropChatModel(chatId: string): void {
    this.sql.exec('DELETE FROM chat_models WHERE chat_id = ?', chatId);
  }
  /**
   * The model that a run of this chat has: null when it is the workspace's. A new message takes the choice of now, and a run that goes on from
   * a card keeps the one of its message.
   */
  turnModel(chatId: string, newMessage: boolean): { model: string | null } | null {
    const own = newMessage ? this.chatModel(chatId) : null;
    if (own) this.sql.exec("UPDATE chat_models SET turn = 'own', turn_model = ? WHERE chat_id = ?", own.model, chatId);
    const row = this.sql.exec("SELECT turn_model FROM chat_models WHERE chat_id = ? AND turn = 'own'", chatId).toArray()[0];
    return row ? { model: row.turn_model === null ? null : s(row.turn_model) } : null;
  }

  /**
   * Everything this object keeps of a chat goes: its events, its cards, its Allows and its staged changes. The copy of its HOME goes on the
   * list of what to remove in the same step, with the other copies of this chat that the storage has (`copies`).
   */
  purgeChat(chatId: string, at: number, copies: BackupRecord[] = []): void {
    this.dropHome(chatId, at);
    for (const copy of copies) this.addHomeDelete(copy, at);
    this.sql.exec('DELETE FROM homes WHERE chat_id = ?', chatId);
    this.setMeta(heardIn(chatId), null);
    this.leaveLine(chatId);
    this.sql.exec('DELETE FROM ad_changes WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM decided_ad_changes WHERE change_id NOT IN (SELECT change_id FROM ad_changes)');
    this.sql.exec('DELETE FROM ad_change_sources WHERE change_id NOT IN (SELECT change_id FROM ad_changes)');
    this.setPlanMode(chatId, false);
    this.dropChatModel(chatId);
    this.sql.exec('DELETE FROM chat_image_bytes WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM events WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM chats WHERE id = ?', chatId);
    this.sql.exec('DELETE FROM cards WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM approvals WHERE chat_id = ?', chatId);
    this.dropCarry(chatId);
  }

  /** What the chat carries, or null. `answered`: it has an answer to go on from. `sent`: an allowed call was let through. */
  carry(chatId: string): { text: string; facts: string; answered: boolean; sent: boolean } | null {
    const row = this.sql.exec('SELECT text, answer, facts, sent FROM carry WHERE chat_id = ?', chatId).toArray()[0];
    return row ? { text: String(row.text), facts: String(row.facts), answered: row.answer !== null, sent: row.sent === 1 } : null;
  }
  /** Replaces the last answers of the chat; the facts stay. */
  setCarry(chatId: string, text: string, answer: string | null = null): void {
    this.sql.exec(
      `INSERT INTO carry (chat_id, text, answer) VALUES (?, ?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET text = excluded.text, answer = excluded.answer`,
      chatId,
      text,
      answer,
    );
  }
  /** The agent went on from its answers: they are facts now, and no order any more. `sent`: with a call that was let through. */
  settleCarry(chatId: string, sent: string | null = null): void {
    const row = this.sql.exec('SELECT text, answer, facts, sent FROM carry WHERE chat_id = ?', chatId).toArray()[0];
    const facts = [row?.facts, row?.answer, sent].filter((part) => typeof part === 'string' && part !== '').join('\n');
    if (facts === '') return;
    this.sql.exec(
      'INSERT OR REPLACE INTO carry (chat_id, text, answer, facts, sent) VALUES (?, ?, NULL, ?, ?)',
      chatId,
      !row || row.answer !== null ? '' : String(row.text),
      facts.slice(-MAX_FACTS),
      sent !== null || row?.sent === 1 ? 1 : 0,
    );
  }
  /** A turn ended well and no session has it: its orders are done with. What happened stays, for the history does not say all of it. */
  closeCarry(chatId: string): void {
    const row = this.sql.exec('SELECT answer, facts FROM carry WHERE chat_id = ?', chatId).toArray()[0];
    const facts = [row?.facts, row?.answer].filter((part) => typeof part === 'string' && part !== '').join('\n');
    this.dropCarry(chatId);
    if (facts) this.sql.exec("INSERT INTO carry (chat_id, text, facts) VALUES (?, '', ?)", chatId, facts.slice(-MAX_FACTS));
  }
  /** The person stopped the chat: answers that it did not go on from yet are no order any more. */
  stopCarry(chatId: string, note: string): void {
    this.sql.exec('UPDATE carry SET text = ? || char(10) || answer, answer = NULL WHERE chat_id = ? AND answer IS NOT NULL', note, chatId);
  }
  /** The chat's saved session has the facts. */
  dropFacts(chatId: string): void {
    this.sql.exec("UPDATE carry SET facts = '', sent = 0 WHERE chat_id = ?", chatId);
  }
  dropCarry(chatId: string): void {
    this.sql.exec('DELETE FROM carry WHERE chat_id = ?', chatId);
  }

  addRun(id: string, kind: 'chat' | 'job', owner: string, at: number): void {
    this.sql.exec("INSERT INTO runs (id, kind, owner, status, started_at) VALUES (?, ?, ?, 'running', ?)", id, kind, owner, at);
  }
  endRun(id: string, status: RunStatus, at: number, note: string | null = null): void {
    this.sql.exec('UPDATE runs SET status = ?, ended_at = ?, note = ? WHERE id = ?', status, at, note, id);
  }
  /** The agent of a chat's run ended well, and what follows (the brain's edits, the save of its session) is not over yet. */
  runAnswered(id: string, brain: 'to keep' | 'kept'): void {
    this.sql.exec('UPDATE runs SET note = ? WHERE id = ?', `answered, brain ${brain}`, id);
  }
  /** Runs that a restart of the Durable Object cut off: nothing runs them any more. The chats whose turn they were, and how far each came. */
  failStaleRuns(at: number): {
    runs: { kind: string; owner: string; startedAt: number }[];
    chats: { id: string; answered: 'to keep' | 'kept' | null }[];
  } {
    const rows = this.sql.exec("SELECT kind, owner, note, started_at FROM runs WHERE status = 'running' ORDER BY started_at").toArray();
    this.sql.exec(
      `UPDATE runs SET status = CASE WHEN note LIKE 'answered%' THEN 'done' ELSE 'failed' END, ended_at = ?, note = 'cut off by a restart'
       WHERE status = 'running'`,
      at,
    );
    const answered = (note: unknown) => (note === 'answered, brain kept' ? 'kept' : note === 'answered, brain to keep' ? 'to keep' : null);
    const chats = new Map(rows.filter((row) => row.kind === 'chat').map((row) => [String(row.owner), answered(row.note)] as const));
    return {
      runs: rows.map((row) => ({ kind: String(row.kind), owner: String(row.owner), startedAt: Number(row.started_at) })),
      chats: [...chats].map(([id, how]) => ({ id, answered: how })),
    };
  }

  addCard(card: Omit<Card, 'status' | 'answer' | 'resumed'>): void {
    this.sql.exec(
      "INSERT INTO cards (id, chat_id, run_id, tool_name, input, call_key, message, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)",
      card.id,
      card.chatId,
      card.runId,
      card.toolName,
      JSON.stringify(card.input),
      card.callKey,
      card.message,
      card.createdAt,
      card.expiresAt,
    );
  }
  card(id: string): Card | null {
    const row = this.sql.exec('SELECT * FROM cards WHERE id = ?', id).toArray()[0];
    return row ? cardOf(row) : null;
  }
  waitingCards(chatId?: string): Card[] {
    const rows =
      chatId === undefined
        ? this.sql.exec("SELECT * FROM cards WHERE status = 'waiting' ORDER BY created_at").toArray()
        : this.sql.exec("SELECT * FROM cards WHERE status = 'waiting' AND chat_id = ? ORDER BY created_at", chatId).toArray();
    return rows.map(cardOf);
  }
  closeCard(id: string, status: Exclude<CardStatus, 'waiting'>, by: string | null, answer: string | null): boolean {
    const before = this.card(id);
    if (!before || before.status !== 'waiting') return false;
    this.sql.exec('UPDATE cards SET status = ?, answered_by = ?, answer = ? WHERE id = ?', status, by, answer, id);
    return true;
  }
  /** Answered cards whose chat has not gone on yet, oldest first. */
  unresumed(): Card[] {
    return this.sql
      .exec("SELECT * FROM cards WHERE status IN ('allowed', 'denied') AND resumed = 0 ORDER BY created_at")
      .toArray()
      .map(cardOf);
  }
  /** The bytes of images that the chat's CLI session holds. */
  imageBytes(chatId: string): number {
    return Number(this.sql.exec('SELECT bytes FROM chat_image_bytes WHERE chat_id = ?', chatId).toArray()[0]?.bytes ?? 0);
  }
  private addImageBytes(chatId: string, bytes: number): void {
    this.sql.exec(
      'INSERT INTO chat_image_bytes (chat_id, bytes) VALUES (?, ?) ON CONFLICT (chat_id) DO UPDATE SET bytes = bytes + excluded.bytes',
      chatId,
      Math.round(bytes),
    );
  }

  /** The seq of a staff message already stored in the chat under this id (a message sent again), or null. */
  messageSeq(chatId: string, messageId: string): number | null {
    const row = this.sql
      .exec(
        "SELECT seq FROM events WHERE chat_id = ? AND type = 'user.message' AND json_extract(payload, '$.messageId') = ? LIMIT 1",
        chatId,
        messageId,
      )
      .toArray()[0];
    return row ? Number(row.seq) : null;
  }

  /** The chat did not go on from these answered cards after all: they wait to go on again. */
  markAnswered(cardIds: string[]): void {
    for (const id of cardIds) this.sql.exec("UPDATE cards SET resumed = 0 WHERE id = ? AND status IN ('allowed', 'denied')", id);
  }

  markResumed(chatId: string): void {
    this.sql.exec("UPDATE cards SET resumed = 1 WHERE chat_id = ? AND status IN ('allowed', 'denied')", chatId);
  }

  addApproval(chatId: string, callKey: string, at: number): void {
    this.sql.exec('INSERT INTO approvals (chat_id, call_key, at) VALUES (?, ?, ?)', chatId, callKey, at);
  }
  /** A fresh Allow of this call in this chat, which nobody used yet; null when there is none. */
  approval(chatId: string, callKey: string, freshSince: number): number | null {
    const row = this.sql
      .exec('SELECT id FROM approvals WHERE chat_id = ? AND call_key = ? AND at >= ? ORDER BY id LIMIT 1', chatId, callKey, freshSince)
      .toArray()[0];
    return row ? n(row.id) : null;
  }
  /** Uses up one fresh Allow of this call in this chat; false when there is none. */
  useApproval(chatId: string, callKey: string, freshSince: number): boolean {
    const id = this.approval(chatId, callKey, freshSince);
    if (id !== null) this.sql.exec('DELETE FROM approvals WHERE id = ?', id);
    return id !== null;
  }
  /** The calls that staff allowed and that the chat did not make yet, as their cards showed them. */
  openAllows(chatId: string, freshSince: number): Card[] {
    return this.sql
      .exec(
        `SELECT * FROM cards WHERE rowid IN (SELECT MAX(c.rowid) FROM cards c JOIN approvals a ON a.chat_id = c.chat_id AND a.call_key = c.call_key
           WHERE c.chat_id = ? AND c.status = 'allowed' AND a.at >= ? GROUP BY c.call_key) ORDER BY created_at`,
        chatId,
        freshSince,
      )
      .toArray()
      .map(cardOf);
  }
  /** The last card of this call that staff allowed in this chat: who allowed it (the id of the person), and the person whose the change is (`actsFor`). */
  allowed(chatId: string, callKey: string): { by: string | null; actsFor: string | null } {
    const row = this.sql
      .exec(
        `SELECT c.answered_by AS allowed_by, (SELECT json_extract(e.payload, '$.actsFor') FROM events e WHERE e.chat_id = c.chat_id
             AND e.type = 'request.opened' AND json_extract(e.payload, '$.requestId') = c.id LIMIT 1) AS acts_for
           FROM cards c WHERE c.chat_id = ? AND c.call_key = ? AND c.status = 'allowed' ORDER BY c.created_at DESC, c.rowid DESC LIMIT 1`,
        chatId,
        callKey,
      )
      .toArray()[0];
    const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
    return { by: text(row?.allowed_by), actsFor: text(row?.acts_for) };
  }
  /**
   * The person whose words the chat's turn follows: who sent the last message or, later than that, answered a question, said what to
   * change in a plan, or said why a call was denied. An Allow, a Deny and an approved plan with no words change nothing. A card that
   * closed by itself names nobody, and a message that was refused started no turn. Empty when the words do not say whose they are.
   */
  personOfTurn(chatId: string): string {
    const row = this.sql
      .exec(
        `SELECT COALESCE(json_extract(payload, '$.userEmail'), json_extract(payload, '$.resolvedBy'), '') AS person FROM events
         WHERE chat_id = ? AND ((type = 'user.message' AND ${WAS_READ}) OR (type = 'request.resolved' AND (
           json_extract(payload, '$.resolution.answers') IS NOT NULL OR json_extract(payload, '$.resolution.feedback') IS NOT NULL
           OR (json_extract(payload, '$.resolution.message') IS NOT NULL AND json_extract(payload, '$.resolution.decision') = 'deny'
             AND json_extract(payload, '$.resolvedBy') IS NOT NULL))))
         ORDER BY seq DESC LIMIT 1`,
        chatId,
      )
      .toArray()[0];
    return String(row?.person ?? '');
  }
  /** The message that the chat's turn answers: the last one a person or a routine sent, but for one that was refused. */
  lastMessage(chatId: string): { text: string } | null {
    const row = this.sql
      .exec(`SELECT payload FROM events WHERE chat_id = ? AND type = 'user.message' AND ${WAS_READ} ORDER BY seq DESC LIMIT 1`, chatId)
      .toArray()[0];
    if (!row) return null;
    const payload = JSON.parse(String(row.payload)) as { text?: unknown };
    return { text: String(payload.text ?? '') };
  }
  /** One Allow that no call can use: the call is too long to repeat for a chat with no session. */
  dropApproval(chatId: string, callKey: string): void {
    this.sql.exec('DELETE FROM approvals WHERE chat_id = ? AND call_key = ?', chatId, callKey);
  }
  /** The Allows of a chat that no call used yet: its turn was stopped. */
  dropApprovals(chatId: string): void {
    this.sql.exec('DELETE FROM approvals WHERE chat_id = ?', chatId);
  }
  /** Old Allows go, but not one whose chat only waits for its turn to go on from that card: all its cards are answered. */
  pruneApprovals(freshSince: number): void {
    this.sql.exec(
      `DELETE FROM approvals WHERE at < ? AND NOT (
         EXISTS (SELECT 1 FROM cards c WHERE c.chat_id = approvals.chat_id AND c.call_key = approvals.call_key AND c.status = 'allowed' AND c.resumed = 0)
         AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.chat_id = approvals.chat_id AND c.status = 'waiting'))`,
      freshSince,
    );
  }
  /** The chat goes on now from the cards that it did not go on from yet: the time in which their Allows count starts here. No other Allow. */
  renewApprovals(chatId: string, at: number): void {
    this.sql.exec(
      `UPDATE approvals SET at = ? WHERE chat_id = ? AND call_key IN
         (SELECT call_key FROM cards WHERE chat_id = ? AND status = 'allowed' AND resumed = 0)`,
      at,
      chatId,
      chatId,
    );
  }

  job(id: string): { answer: JobRunAnswer | null } | null {
    const row = this.sql.exec('SELECT answer FROM jobs WHERE id = ?', id).toArray()[0];
    if (!row) return null;
    return { answer: row.answer === null ? null : (JSON.parse(String(row.answer)) as JobRunAnswer) };
  }
  startJob(id: string, at: number): void {
    this.sql.exec('INSERT INTO jobs (id, answer, started_at) VALUES (?, NULL, ?)', id, at);
  }
  setJobAnswer(id: string, answer: JobRunAnswer): void {
    this.sql.exec('UPDATE jobs SET answer = ? WHERE id = ?', JSON.stringify(answer), id);
  }
  forgetJob(id: string): void {
    this.sql.exec('DELETE FROM jobs WHERE id = ?', id);
  }
  pruneJobs(startedBefore: number): void {
    this.sql.exec('DELETE FROM jobs WHERE started_at < ?', startedBefore);
  }
}
