// The madison MCP server of a cloud chat, served by the outbound hook on TOOLS_HOST: the tools of CHAT_TOOLS
// (@madison/chat-tools), the same that the agent service gives a self-hosted chat. They run in the Worker, never in the sandbox. Streamable HTTP with JSON answers and no session: initialize, ping, tools/list and tools/call, one
// message per request (no batch). A job gets no tool: it lists none and every call is refused. The chat, the workspace and the
// person of a call are the run's (`token`), never the arguments'.
// render_chart and propose_rule: the shared check, then the object puts the call in the chat, and the thread draws it.
// publish_report: the shared check, then the object keeps the report in Postgres and puts it in the chat.
// ask_question: the shared check, then the object shows the question card and parks the run, as it does for an Allow / Deny card.
// list_routines, read_records and the tools that change routines, alerts and chats: the shared check of the input, then the object, which asks for the
// Allow on a card before each change and runs it as the person of the turn (actions.ts).
// web_fetch: the address rules first (a refused address is not counted), then room of the run for the page, then the workspace's
// daily cap (the object counts it), then the fetch, then one log line (host, path, status, bytes; never the query or the text).

import {
  type ActionToolName,
  AGENT_ACTION_DESCRIPTIONS,
  AGENT_ACTION_SHAPES,
  AGENT_READ_TOOL_NAMES,
  CHART_DESCRIPTION,
  chartSpec,
  chartShape,
  CHAT_TOOLS,
  type ChatToolName,
  checkHint,
  inputProblem,
  inputSchemaOf,
  isActionTool,
  proposeRule,
  publishedAnswer,
  type Question,
  PLAN_DESCRIPTION,
  PLAN_TOOL_NAME,
  planShape,
  QUESTION_DESCRIPTION,
  QUESTION_TOOL_NAME,
  questionShape,
  readPlan,
  readQuestions,
  readReport,
  renderChart,
  type Report,
  REPORT_DESCRIPTION,
  REPORT_TOOL_NAME,
  reportShape,
  ruleProposal,
  RULE_PROPOSAL_DESCRIPTION,
  ruleProposalShape,
  type ShownToolName,
  type ToolResult,
  unknownReport,
} from '@madison/chat-tools';
import { reportError } from '@madison/errors';
import {
  pageForModel,
  WEB_FETCH_DESCRIPTION,
  WEB_FETCH_MAX_BYTES,
  WEB_FETCH_TOOL,
  webFetchLogLine,
  webUrl,
} from '../../../apps/server/src/web-page.ts';
import { MAX_SHOWN_BYTES } from './config.ts';
import type { ActionCall, ActionVerdict, ReportVerdict, Scope, ShownCall, ShownVerdict } from './ports.ts';
import type { BodyRead } from './request-body.ts';
import { fetchPublicPage, type Resolve, WebFetchError } from './web-fetch.ts';

/** The protocol versions this server speaks; the newest is the answer to any other. */
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
/** A message larger than this is refused: the largest call here is a long report (a model writes no more in one call). */
const MAX_MESSAGE = 256 * 1024;
/** The model may still read this before its CLI stops; the CLI's session keeps it. */
const ASKED =
  'The card with your question is in the chat. Your turn stops here. When the person has answered, the next message has the answers.';
const PLANNED =
  'The card with your plan is in the chat. Your turn stops here. When the person has answered, the next message says what to do.';
/** A page takes this much room while it is read: its parts, and the whole text made of them. So a run holds a few pages at a time. */
export const PAGE_ROOM = 2 * WEB_FETCH_MAX_BYTES;
const BUSY = 'Madison reads too many pages at the same time now. Try this page again in a moment.';
/** The object has this long to put a card in the chat. */
const SHOW_MS = 15_000;
/** launch_chat takes longer: 52 s of the object (LAUNCH_ACTION_MS), after 2.5 s for who allowed it. Codex waits 60 s for a tool (cli.ts). */
const LAUNCH_SHOW_MS = 57_000;

/** The object's answer to a fetch: counted, or refused with a message (`unchecked`: the cap could not be read). */
export type FetchVerdict = { ok: true } | { ok: false; message: string; unchecked?: boolean };

export type ToolsDeps = {
  /** Reads a body of at most `max` bytes, inside the room and the time of the run (request-body.ts). */
  read(request: Request, max: number): Promise<BodyRead>;
  /** Room of the run and of the process for what a call brings into memory; the hook gives it back when the answer is there (request-body.ts). */
  room(bytes: number): Promise<'ended' | 'no room' | 'busy' | null>;
  /** Before a call of the run of `token` goes on: its turn did something. */
  noteCall(token: string): Promise<void>;
  /** The object's check and count of one fetch for the run of `token` (a chat's only). */
  webFetch(token: string): Promise<FetchVerdict>;
  /** Why the run of `token` does not open pages of `host`; null when it may. Not counted. `from`: after a redirect, the host that was asked for. */
  siteRefusal(token: string, host: string, from?: string): Promise<string | null>;
  /** The object puts a checked call into the chat of the run of `token`. */
  showTool(token: string, call: ShownCall): Promise<ShownVerdict>;
  /** The object asks the person on a card, and parks the run of `token`. */
  askPerson(token: string, questions: Question[]): Promise<ShownVerdict>;
  /** The object shows the plan on a card, and parks the run of `token`. */
  proposePlan(token: string, plan: string): Promise<ShownVerdict>;
  /** The object runs a routine, alert or chat tool, or opens the card that a change needs first. */
  runAction(token: string, call: ActionCall): Promise<ActionVerdict>;
  /** The object publishes a checked report in the chat of the run of `token`. */
  publishReport(token: string, report: Report): Promise<ReportVerdict>;
  fetch: typeof fetch;
  resolve?: Resolve;
  log?: (line: string) => void;
  /** For the line of a page that was asked for: never left out (log-share.ts). The day's cap bounds them. Default `log`. */
  logOpened?: (line: string) => void;
  /** The time limit of showTool; tests give a short one. */
  showMs?: number;
};

const WEB_FETCH = {
  name: WEB_FETCH_TOOL,
  description: WEB_FETCH_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: { url: { type: 'string', maxLength: 2048, description: 'A full http(s) address, such as https://example.com/about' } },
    required: ['url'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
};

/** The tools that the thread draws: what the model reads, and the shared check with the tool's answer. */
const SHOWN: Record<
  ShownToolName,
  {
    description: string;
    shape: Parameters<typeof inputSchemaOf>[0];
    /** The whole check. Its output holds the fields of the tool only. */
    spec: { parse(args: unknown): Record<string, unknown> };
    run: (args: unknown) => ToolResult;
  }
> = {
  render_chart: { description: CHART_DESCRIPTION, shape: chartShape, spec: chartSpec, run: renderChart },
  propose_rule: { description: RULE_PROPOSAL_DESCRIPTION, shape: ruleProposalShape, spec: ruleProposal, run: proposeRule },
};
const isShown = (name: ChatToolName): name is ShownToolName => Object.hasOwn(SHOWN, name);

const listed = (name: ChatToolName): object => {
  if (isShown(name)) return { name, description: SHOWN[name].description, inputSchema: inputSchemaOf(SHOWN[name].shape) };
  if (isActionTool(name))
    return { name, description: AGENT_ACTION_DESCRIPTIONS[name], inputSchema: inputSchemaOf(AGENT_ACTION_SHAPES[name]) };
  switch (name) {
    case 'ask_question':
      return { name, description: QUESTION_DESCRIPTION, inputSchema: inputSchemaOf(questionShape) };
    case 'propose_plan':
      return { name, description: PLAN_DESCRIPTION, inputSchema: inputSchemaOf(planShape) };
    case 'publish_report':
      return { name, description: REPORT_DESCRIPTION, inputSchema: inputSchemaOf(reportShape) };
    case 'web_fetch':
      return WEB_FETCH;
  }
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rpcError = (id: unknown, code: number, message: string): Response =>
  json(code === -32700 || code === -32600 ? 400 : 200, { jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const result = (id: unknown, value: unknown): Response => json(200, { jsonrpc: '2.0', id, result: value });
const toolText = (id: unknown, text: string, isError = false): Response =>
  result(id, { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** One request to the madison MCP server of the run of `token`, whose scope the hook found. */
export async function serveTools(request: Request, token: string, workspaceId: string, scope: Scope, deps: ToolsDeps): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const sent = await deps.read(request, MAX_MESSAGE);
  if ('problem' in sent) {
    if (sent.problem === 'too large' || sent.problem === 'too many values')
      return json(413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'The message is too large.' } });
    deps.log?.(`outbound ${workspaceId} tools: body not read: ${sent.problem}`);
    const message = sent.problem === 'ended' ? 'This run of Madison has ended.' : 'Madison could not read the message now. Try again.';
    return json(503, { jsonrpc: '2.0', id: null, error: { code: -32603, message } });
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(sent.bytes);
  } catch {
    return rpcError(null, -32700, 'The message is not UTF-8.');
  }
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, 'The message is not JSON.');
  }
  if (!isRecord(message) || message.jsonrpc !== '2.0') return rpcError(null, -32600, 'One JSON-RPC 2.0 message per request.');
  const { id, method } = message;
  // A notification or an answer: taken, nothing to say.
  if (id === undefined || id === null || typeof method !== 'string') return new Response(null, { status: 202 });
  if (typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'The id is a string or a number.');
  const params = isRecord(message.params) ? message.params : {};
  switch (method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      return result(id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'madison', version: '1.0.0' },
      });
    }
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, { tools: scope.kind === 'chat' ? CHAT_TOOLS.map(listed) : [] });
    case 'tools/call':
      return call(id, params, token, workspaceId, scope, deps);
    default:
      return rpcError(id, -32601, `${method.slice(0, 80)} is not served here.`);
  }
}

async function call(
  id: string | number,
  params: Record<string, unknown>,
  token: string,
  workspaceId: string,
  scope: Scope,
  deps: ToolsDeps,
): Promise<Response> {
  const name = CHAT_TOOLS.find((tool) => tool === params.name);
  if (!name) return rpcError(id, -32602, `The tools here are ${CHAT_TOOLS.join(', ')}.`);
  if (scope.kind !== 'chat') return toolText(id, `A job has no ${name}: only a chat has it.`, true);
  await deps.noteCall(token);
  if (isShown(name)) return show(id, name, params.arguments, token, workspaceId, deps);
  if (isActionTool(name)) return act(id, name, params.arguments, token, workspaceId, deps);
  switch (name) {
    case 'ask_question':
      return ask(id, params.arguments, token, workspaceId, deps);
    case 'propose_plan':
      return propose(id, params.arguments, token, workspaceId, deps);
    case 'publish_report':
      return publish(id, params.arguments, token, workspaceId, deps);
    case 'web_fetch':
      return readPage(id, params, token, workspaceId, deps);
  }
}

/** A tool that the thread draws. A wrong input goes back to the model, and the chat shows nothing of it. */
async function show(
  id: string | number,
  name: ShownToolName,
  args: unknown,
  token: string,
  workspaceId: string,
  deps: ToolsDeps,
): Promise<Response> {
  const checked = SHOWN[name].run(isRecord(args) ? args : {});
  if (checked.isError) return result(id, checked);
  // Only what the check knows goes into the chat: a field that the model made up is dropped.
  const input = SHOWN[name].spec.parse(args);
  if (new TextEncoder().encode(JSON.stringify(input)).length > MAX_SHOWN_BYTES)
    return toolText(id, `This is larger than ${MAX_SHOWN_BYTES / 1024} KB. Send fewer rows or shorter texts.`, true);
  const answer = checked.content.map((part) => part.text).join('\n');
  return inTime(id, name, workspaceId, deps, async () => {
    const verdict = await deps.showTool(token, { name, input, answer });
    return verdict.ok ? checked : failed(verdict.message);
  });
}

/** publish_report: the shared check here, then the object keeps the report and gives its id and revision. */
async function publish(id: string | number, args: unknown, token: string, workspaceId: string, deps: ToolsDeps): Promise<Response> {
  const read = readReport(isRecord(args) ? args : {});
  if (!read.ok) return result(id, read.answer);
  return inTime(id, REPORT_TOOL_NAME, workspaceId, deps, async () => {
    const verdict = await deps.publishReport(token, read.report);
    if (verdict.ok) return publishedAnswer(verdict);
    return 'unknown' in verdict ? unknownReport(read.report.reportId ?? '') : failed(verdict.message);
  });
}

/** ask_question: the shared check here, then the object shows the card and stops the turn until the person answers. */
async function ask(id: string | number, args: unknown, token: string, workspaceId: string, deps: ToolsDeps): Promise<Response> {
  const read = readQuestions(isRecord(args) ? args : {});
  if (!read.ok) return result(id, read.answer);
  return inTime(id, QUESTION_TOOL_NAME, workspaceId, deps, async () => {
    const verdict = await deps.askPerson(token, read.questions);
    return verdict.ok ? { content: [{ type: 'text', text: ASKED }] } : failed(verdict.message);
  });
}

/** propose_plan: as ask_question, with the plan card. */
async function propose(id: string | number, args: unknown, token: string, workspaceId: string, deps: ToolsDeps): Promise<Response> {
  const read = readPlan(isRecord(args) ? args : {});
  if (!read.ok) return result(id, read.answer);
  return inTime(id, PLAN_TOOL_NAME, workspaceId, deps, async () => {
    const verdict = await deps.proposePlan(token, read.plan);
    return verdict.ok ? { content: [{ type: 'text', text: PLANNED }] } : failed(verdict.message);
  });
}

/** A routine, alert or chat tool. An input that the app would refuse goes back to the model before any card. */
async function act(
  id: string | number,
  name: ActionToolName,
  args: unknown,
  token: string,
  workspaceId: string,
  deps: ToolsDeps,
): Promise<Response> {
  const input = isRecord(args) ? args : {};
  const problem = inputProblem(name, input);
  if (problem)
    return toolText(id, `${name} input does not match the tool's fields: ${problem}. Call it again with only the documented fields.`, true);
  return inTime(
    id,
    name,
    workspaceId,
    deps,
    async () => {
      const verdict = await deps.runAction(token, { name, input });
      return verdict.ok ? { content: [{ type: 'text', text: verdict.text }] } : failed(verdict.text);
    },
    (AGENT_READ_TOOL_NAMES as readonly string[]).includes(name)
      ? 'Madison could not read this. Try once more.'
      : `Madison does not know whether the change was made: ${checkHint(name)} before you try again.`,
  );
}

const failed = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** A tool's answer from the object, or a plain error with an id when the object fails or takes too long. */
async function inTime(
  id: string | number,
  name: ChatToolName,
  workspaceId: string,
  deps: ToolsDeps,
  ask: () => Promise<ToolResult>,
  // The call may still end in the object: a second one would be a second card.
  unsure = 'Madison does not know whether the chat shows this. Do not call again in this turn: tell the person, and go on in text.',
): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('the workspace did not answer in time')),
      deps.showMs ?? (name === 'launch_chat' ? LAUNCH_SHOW_MS : SHOW_MS),
    );
  });
  try {
    return result(id, await Promise.race([ask(), late]));
  } catch (error) {
    const { text } = reportError({
      where: `tools ${workspaceId}: ${name}`,
      error,
      text: unsure,
      log: deps.log,
    });
    return toolText(id, text, true);
  } finally {
    clearTimeout(timer);
  }
}

async function readPage(
  id: string | number,
  params: Record<string, unknown>,
  token: string,
  workspaceId: string,
  deps: ToolsDeps,
): Promise<Response> {
  const log = deps.log ?? (() => {});
  const url = isRecord(params.arguments) ? params.arguments.url : undefined;
  const checked = webUrl(url);
  if ('error' in checked) {
    log(webFetchLogLine(workspaceId, url, 'refused'));
    return toolText(id, checked.error, true);
  }
  // A redirect asks the same. An object that does not answer refuses.
  const refusal = (host: string, from?: string) =>
    deps.siteRefusal(token, host, from).catch(() => 'Madison could not check this page. Try again in a moment.');
  const refused = await refusal(checked.url.hostname);
  if (refused !== null) {
    log(webFetchLogLine(workspaceId, url, 'refused'));
    return toolText(id, refused, true);
  }
  // Not counted: a page that finds no room is not opened. The wait has an end, and the model gets an answer.
  const problem = await deps.room(PAGE_ROOM).catch(() => 'no room' as const);
  if (problem) {
    log(webFetchLogLine(workspaceId, url, 'failed'));
    return toolText(id, problem === 'ended' ? 'This run of Madison has ended.' : BUSY, true);
  }
  return openPage(id, url, token, workspaceId, (host) => refusal(host, checked.url.hostname), deps);
}

async function openPage(
  id: string | number,
  url: unknown,
  token: string,
  workspaceId: string,
  refusal: (host: string) => Promise<string | null>,
  deps: ToolsDeps,
): Promise<Response> {
  const log = deps.log ?? (() => {});
  const logOpened = deps.logOpened ?? log;
  const verdict = await deps.webFetch(token).catch((): FetchVerdict => ({ ok: false, message: '', unchecked: true }));
  if (!verdict.ok) {
    log(webFetchLogLine(workspaceId, url, verdict.unchecked ? 'failed' : 'capped'));
    return toolText(id, verdict.message || 'Madison could not check this workspace. Try again in a moment.', true);
  }
  try {
    const page = await fetchPublicPage(url, { fetch: deps.fetch, refusal, ...(deps.resolve ? { resolve: deps.resolve } : {}) });
    logOpened(webFetchLogLine(workspaceId, page.url, page.status, page.bytes));
    if (page.status >= 400) return toolText(id, `The page answered ${page.status}.`, true);
    return toolText(id, pageForModel(page));
  } catch (err) {
    logOpened(webFetchLogLine(workspaceId, url, 'failed'));
    return toolText(id, err instanceof WebFetchError ? err.message : 'The page could not be fetched.', true);
  }
}
