/**
 * What of the logs of the three Workers may leave for the log destination. A line can hold anything: the message of another service, a file
 * name, a person's words. So nothing of a line is sent as it is. `kind` has only texts of Madison's own source (words.generated.json, made
 * by scripts/cloud/log-words.mjs), with `…` in the place of every value, and the other fields have a fixed name and a strict form.
 * The full line stays in the logs of the platform, where `errorId`, `jobId` and `workspaceId` find it.
 */

/** scripts/cloud/log-words.mjs says what each list has. */
export interface Words {
  texts: string[][];
  names: string[];
  routes: string[];
}

/** The parts of a tail item that are read (`TraceItem` of the platform). Never the request: its address and headers are a person's. */
export interface TailItem {
  event: object | null;
  eventTimestamp: number | null;
  scriptName: string | null;
  scriptVersion?: { id?: string };
  outcome: string;
  truncated?: boolean;
  logs: readonly TailLog[];
  exceptions: readonly { timestamp: number; name: string; message: unknown }[];
}
interface TailLog {
  timestamp: number;
  level: string;
  message: unknown;
  errorInfo?: readonly ({ name: string; message: string } | null)[];
}

export type Level = 'info' | 'warn' | 'error';
export interface SentLine {
  timestamp: string;
  worker: string;
  version?: string;
  /** What started the Worker: a request, a cron, a message of a queue. */
  trigger: string;
  level: Level;
  kind: string;
  /** A line that staff must read now. */
  staff?: true;
  errorId?: string;
  workspaceId?: string;
  jobId?: string;
  jobKind?: string;
  statusCode?: number;
  /** The platform cut the logs of this run: some lines are missing. */
  cut?: true;
  /** `ms_first_word`: milliseconds from the start of a run (RUN_STEPS). */
  [ms: `ms_${string}`]: number;
}

const HIDDEN = '…';
const LINE_CHARS = 10_000;
const KIND_CHARS = 400;
const DEPTH = 5;
/** How many forms a text is tried in, at each depth: `workspace …: run …` also fits, but `workspace …: run … failed: …` says more. */
const TRIES = [6, 3];

/** Names of errors that are not Madison's own. */
const ERROR_NAMES = [
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'AggregateError',
  'AbortError',
  'TimeoutError',
  'DataCloneError',
  'NonRetryableError',
  'WorkflowTimeoutError',
  'PostgresError',
  'DatabaseError',
  'DrizzleQueryError',
  'DrizzleError',
  'ZodError',
  'APIError',
  'BetterAuthError',
];
/** Texts that say what went wrong, with no value in them: of the platform, the database and the network. */
const KNOWN_TEXTS = [
  // The names of the key rows (packages/core/madison/secrets/workspace-key.ts), never a key.
  'anthropic-api-key',
  'openai-api-key',
  'gemini-api-key',
  'zernio-api-key',
  'fetch failed',
  'internal error',
  'Network connection lost.',
  'Network connection lost',
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
  'The operation was aborted',
  'The operation was aborted.',
  'The operation was aborted due to timeout',
  'This operation was aborted',
  'Worker exceeded CPU time limit.',
  'Worker exceeded memory limit.',
  'Too many subrequests.',
  'The script will never generate a response.',
  'Durable Object reset because its code was updated.',
  'Durable Object is overloaded. Too many requests queued.',
  'Durable Object is overloaded. Requests queued for too long.',
  'Durable Object storage operation exceeded timeout which caused object to be reset.',
  'Cannot perform I/O on behalf of a different request.',
  'canceling statement due to statement timeout',
  'canceling statement due to lock timeout',
  'terminating connection due to idle-in-transaction timeout',
  'terminating connection due to administrator command',
  'deadlock detected',
  'sorry, too many clients already',
];
const KNOWN_TEMPLATES = [
  // What stands before the reason of a failed job: JOB_LIMIT of packages/core/madison/stored-errors.ts, and the codes of the agent service.
  ['a cap of the workspace: ', ''],
  ['invalid_result: ', ''],
  ['invalid_request: ', ''],
  ['not_found: ', ''],
  ['internal: ', ''],
  ['Failed query: ', ''],
  ['permission denied for ', ''],
  ['duplicate key value violates unique constraint ', ''],
  ['new row violates row-level security policy for table ', ''],
  ['relation ', ' does not exist'],
  ['column ', ' does not exist'],
  ['Unexpected token ', ' is not valid JSON'],
  ['Cannot read properties of ', ' (reading ', ')'],
];
/** What the system and the network say. A word or a number of a person has the same form, so each one has its name here. */
const SYSTEM_CODE =
  /^(?:ECONN(?:RESET|REFUSED|ABORTED)|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|EPROTO|E(?:HOST|NET)UNREACH|EADDRINUSE|ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ENOTEMPTY|ENOSPC|EMFILE|EINVAL|ABORT_ERR|ERR_INVALID_URL|UND_ERR_(?:ABORT|ABORTED|BODY_TIMEOUT|BPL_MISSING_UPSTREAM|CLOSED|CONNECT_TIMEOUT|DESTROYED|HEADERS_OVERFLOW|HEADERS_TIMEOUT|INFO|INVALID_ARG|INVALID_RETURN_VALUE|MAX_ORIGINS_REACHED|NOT_SUPPORTED|PRX_CONN|PRX_TLS|REDIRECT_MAX|REQ_CONTENT_LENGTH_MISMATCH|REQ_RETRY|RESPONSE|RESPONSE_STATUS_CODE|RES_CONTENT_LENGTH_MISMATCH|RES_EXCEEDED_MAX_SIZE|SOCKET|WS_MESSAGE_SIZE_EXCEEDED))$/;
/** The five signs of a Postgres error (`57014`), of the classes that a query can give. */
const SQL_STATE = /^(?:0[08AB]|2[1-8]|34|40|42|5[3-8]|P0|XX)[0-9A-Z]{3}$/;
/** The `pg` driver gives its errors the name `error`. */
const DATABASE_NAMES = new Set(['error', 'PostgresError', 'DatabaseError']);

/** The number is the framework's own id of an error, which stands before a request only (apps/web/instrumentation.ts). */
const ERROR_LINE = /^error (?:([2-9A-HJKMNP-TV-Z]{8}|\d{1,10}(?= [A-Z]{3,7} \/))|with no id) (.*)$/;
const REQUEST = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/\S*)$/;
/** As apps/scheduler names a job in its lines: `job <id> (daily-review) of workspace <id>`. */
const JOB = /^job ([0-9a-f]{24}) \(([a-z]+(?:-[a-z]+)*)\)(?: of workspace [^\s:]+)?(?=: |$)/;
const JOB_ID = /^[0-9a-f]{24}$/;
/** packages/core/madison/cloud/sign-up.ts makes them. */
const WORKSPACE_ID = /^w[0-9a-f]{24}$/;
const WORKSPACE_IN_LINE = /\bworkspace (w[0-9a-f]{24})\b/;
const RUN_TIMES = /^run \S+: ms from its start: ([a-zA-Z0-9, ]+)/;
/** The steps of src/workspace.ts (`mark`). */
const RUN_STEPS = [
  'sandbox asked',
  'sandbox ready',
  'sandbox up',
  'brain copied',
  'folder ready',
  'agent started',
  'first word',
  'first AI call',
];
/** The workspace Worker writes nearly all its lines at one level. */
const SAYS_ERROR = /^(?:ALERT |PAGE STAFF)/;
const SAYS_WARNING =
  /^keys |\b(?:not|failed|cannot|refused|stopped|hangs|cut off|put aside|left out|too (?:many|much|large)|no room|no web search|no answer|is busy|upstream answered|call: answer)\b/;
/** The answer of a call at the end of a line: `ad change a1 of chat c1: confirm -> 502`. */
const REFUSED_CALL = / -> [45]\d\d$/;
/** The lines of a normal day that the alerts need. The others stay in the logs of the platform. */
const INFO_SENT = new Set([
  'Agent job started',
  'Agent job runs now',
  'Agent job stored',
  'Agent job result not stored',
  'Second try of a report',
  'Sweep finished',
  'run times',
]);
/** A person who closes the page is no problem. */
const QUIET_OUTCOMES = new Set(['ok', 'canceled', 'responseStreamDisconnected']);
const OUTCOMES = new Set([
  'exception',
  'exceededCpu',
  'exceededMemory',
  'exceededWallTime',
  'loadShed',
  'daemonDown',
  'scriptNotFound',
  'unknown',
]);
const WORKER_NAME = /^[a-z][a-z0-9-]{0,62}$/;
const VERSION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** How many `: ` of a line can end its place. Each try reads the list, and a person's text can have hundreds. */
const PLACE_TRIES = 4;
/** The most that errorForLog writes. */
const CAUSES = 5;

const lettersOf = (text: string) => text.replace(/[^\p{L}]/gu, '').length;

/** The values between the parts, or null when the text is not of this form. */
function valuesOf(text: string, parts: readonly string[]): string[] | null {
  const first = parts[0]!;
  const last = parts.at(-1)!;
  if (!text.startsWith(first) || !text.endsWith(last) || text.length < first.length + last.length) return null;
  const end = text.length - last.length;
  const values: string[] = [];
  let from = first.length;
  for (const part of parts.slice(1, -1)) {
    const at = text.indexOf(part, from);
    if (at < 0 || at + part.length > end) return null;
    values.push(text.slice(from, at));
    from = at + part.length;
  }
  values.push(text.slice(from, end));
  return values;
}

/** Reads what a text is about, with nothing of its values. */
function kindReader(words: Words): (text: string) => string {
  const whole = new Set(KNOWN_TEXTS);
  const names = new Set([...ERROR_NAMES, ...words.names]);
  const routes = new Set(words.routes);
  const templates = [...KNOWN_TEMPLATES];
  for (const parts of words.texts) {
    if (parts.length === 1) whole.add(parts[0]!.trim());
    else templates.push(parts);
  }
  // The ones with the most words of their own come first.
  const sorted = templates.map((parts) => ({ parts, letters: lettersOf(parts.join('')) })).sort((a, b) => b.letters - a.letters);

  function textKind(text: string, depth: number): string {
    const line = text.trim();
    if (!line) return '';
    if (whole.has(line)) return line;
    if (depth >= DEPTH) return HIDDEN;
    const error = errorKind(line, depth);
    if (error) return error;
    let best = HIDDEN;
    let tries = TRIES[depth] ?? 1;
    for (const { parts } of sorted) {
      const values = valuesOf(line, parts) ?? valuesOf(` ${line} `, parts);
      if (!values) continue;
      const said = parts.reduce((before, part, at) => `${before}${textKind(values[at - 1]!, depth + 1)}${part}`).trim();
      if (lettersOf(said) > lettersOf(best)) best = said;
      tries -= 1;
      if (tries === 0) break;
    }
    return best;
  }

  /** `TypeError: fetch failed <- Error ECONNRESET: … [at …]`, as errorForLog writes it. Null when it does not start with a known name. */
  function errorKind(line: string, depth: number): string | null {
    const said: string[] = [];
    for (const one of line.split(' <- ', CAUSES)) {
      const found = /^([A-Za-z]+)(?: ([^\s:]+))?: ?(.*)$/.exec(one.replace(/ \[at .*$/, ''));
      const [, name = '', sign] = found ?? [];
      const known = sign !== undefined && (DATABASE_NAMES.has(name) ? SQL_STATE : SYSTEM_CODE).test(sign);
      if (!found || !(names.has(name) || (name === 'error' && known))) {
        if (said.length === 0) return null;
        said.push(textKind(one, depth + 1));
        continue;
      }
      const code = sign === undefined ? '' : ` ${known ? sign : HIDDEN}`;
      said.push(`${name}${code}: ${textKind(found[3]!, depth + 1)}`);
    }
    return said.join(' <- ');
  }

  /** `<where>: <error>`: where is a request, a job or a text of the source. */
  function placeKind(rest: string): string {
    let at = rest.indexOf(': ');
    for (let tries = 0; at >= 0 && tries < PLACE_TRIES; tries += 1, at = rest.indexOf(': ', at + 1)) {
      const where = rest.slice(0, at);
      const request = REQUEST.exec(where);
      const job = JOB.exec(where);
      let said = textKind(where, 1);
      if (request) said = `${request[1]} ${routes.has(request[2]!) ? request[2] : HIDDEN}`;
      else if (job) said = `job (${whole.has(job[2]!) ? job[2] : HIDDEN})`;
      if (said !== HIDDEN) return `${said}: ${textKind(rest.slice(at + 2), 1)}`;
    }
    const first = rest.indexOf(': ');
    return first < 0 ? textKind(rest, 1) : `${HIDDEN}: ${textKind(rest.slice(first + 2), 1)}`;
  }

  return (text) => {
    const line = text
      .slice(0, LINE_CHARS)
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .trim();
    const error = ERROR_LINE.exec(line);
    const said = error ? `error ${placeKind(error[2]!)}` : textKind(line, 0);
    return said.replace(/…(?:[\s:,.;-]*…)+/g, HIDDEN).slice(0, KIND_CHARS);
  };
}

const field = (value: unknown, form: RegExp): string | undefined => (typeof value === 'string' && form.test(value) ? value : undefined);

function triggerOf(event: object | null): string {
  if (!event) return 'other';
  if ('request' in event) return 'request';
  if ('cron' in event) return 'cron';
  if ('queue' in event) return 'queue';
  if ('rpcMethod' in event) return 'rpc';
  if ('scheduledTime' in event) return 'alarm';
  return 'other';
}

function runTimes(line: string): Partial<SentLine> | null {
  const found = RUN_TIMES.exec(line);
  if (!found) return null;
  const times: Partial<SentLine> = {};
  for (const step of found[1]!.split(', ')) {
    const at = step.lastIndexOf(' ');
    const ms = Number(step.slice(at + 1));
    const name = step.slice(0, at);
    if (RUN_STEPS.includes(name) && Number.isSafeInteger(ms)) times[`ms_${name.toLowerCase().replaceAll(' ', '_')}`] = ms;
  }
  return times;
}

/** A line of packages/core/logger.ts. */
function jsonLine(text: string): (Record<string, unknown> & { level: string; message: string }) | null {
  if (!text.startsWith('{')) return null;
  try {
    const line = JSON.parse(text) as Record<string, unknown>;
    return typeof line.level === 'string' && typeof line.message === 'string'
      ? { ...line, level: line.level, message: line.message }
      : null;
  } catch {
    return null;
  }
}

const LEVELS: Record<string, Level> = { WARN: 'warn', ERROR: 'error', CRITICAL: 'error', warn: 'warn', error: 'error' };

/** What the log destination gets of these runs. */
export function lineReader(words: Words): (items: readonly TailItem[]) => SentLine[] {
  const kindOf = kindReader(words);
  const kinds = new Set(words.texts.filter((parts) => parts.length === 1).map((parts) => parts[0]!));

  function said(log: TailLog): Partial<SentLine> & { level: Level; kind: string } {
    const args = Array.isArray(log.message) ? log.message : [log.message];
    const text = args.filter((one) => typeof one === 'string').join(' ');
    const json = jsonLine(text);
    const line = json?.message ?? text;
    const times = runTimes(line);
    if (times) return { level: 'info', kind: 'run times', ...times };
    let kind = kindOf(line);
    const causes = json ? [json.errorStack ?? json.errorMessage] : (log.errorInfo ?? []).map((one) => one && `${one.name}: ${one.message}`);
    for (const cause of causes) if (typeof cause === 'string') kind = `${kind || HIDDEN} | ${kindOf(cause)}`.slice(0, KIND_CHARS);
    const error = ERROR_LINE.exec(line);
    const job = error && JOB.exec(error[2]!);
    const jobKind = job?.[2] ?? field(json?.kind, /^[a-z]+(?:-[a-z]+)*$/);
    let level = LEVELS[json?.level ?? log.level] ?? 'info';
    if (error || SAYS_ERROR.test(line)) level = 'error';
    else if (level === 'info' && !json && (SAYS_WARNING.test(kind) || REFUSED_CALL.test(line))) level = 'warn';
    const status = json?.statusCode;
    return {
      level,
      kind: kind || HIDDEN,
      staff: line.startsWith('PAGE STAFF') || undefined,
      errorId: error?.[1],
      workspaceId: field(json?.workspaceId, WORKSPACE_ID) ?? WORKSPACE_IN_LINE.exec(line)?.[1],
      jobId: job?.[1] ?? field(json?.jobId, JOB_ID),
      jobKind: jobKind !== undefined && kinds.has(jobKind) ? jobKind : undefined,
      statusCode: Number.isInteger(status) && (status as number) >= 100 && (status as number) < 600 ? (status as number) : undefined,
    };
  }

  return (items) =>
    items.flatMap((item) => {
      const run = {
        worker: field(item.scriptName, WORKER_NAME) ?? 'unknown',
        version: field(item.scriptVersion?.id, VERSION),
        trigger: triggerOf(item.event),
        cut: item.truncated === true || undefined,
      };
      const at = (ms: number | null) => new Date(Number.isFinite(ms) ? ms! : Date.now()).toISOString();
      const lines = item.logs.map((log) => ({ timestamp: at(log.timestamp), ...run, ...said(log) }) as SentLine);
      const errors = item.exceptions.map(({ timestamp, name, message }): SentLine => ({
        timestamp: at(timestamp),
        ...run,
        level: 'error',
        kind: `not caught: ${kindOf(`${name}: ${String(message)}`)}`,
      }));
      if (errors.length === 0 && !QUIET_OUTCOMES.has(item.outcome)) {
        const outcome = OUTCOMES.has(item.outcome) ? item.outcome : HIDDEN;
        errors.push({ timestamp: at(item.eventTimestamp), ...run, level: 'error', kind: `the run ended: ${outcome}` });
      }
      return [...lines.filter(({ level, kind }) => level !== 'info' || INFO_SENT.has(kind)), ...errors];
    });
}
