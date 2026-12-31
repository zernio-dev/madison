// How the sandbox runs each agent CLI for one turn or job: its command line, its environment and the files it reads, and
// how its JSON output reads. No key is here: the CLIs call placeholder hosts (config.ts), and the outbound hook adds keys
// on the way out. The base URL and resume flags of each CLI are set here only.

import { cloudNote, type RunKind } from '../../../apps/server/src/agent-texts.ts';
import { CODEX_TOOLS_NOTE, codexDirectTools } from '../../../apps/server/src/runtime/codex-base.ts';
import { GEMINI_BASE_SETTINGS, GEMINI_DEFAULT_MODEL } from '../../../apps/server/src/runtime/gemini-base.ts';
import { CODEX_JOB_NOTE, GEMINI_JOB_NOTE, jsonAnswer, jsonInstructions } from '../../../apps/server/src/runtime/job-answer.ts';
import { CHAT_TOOLS } from '@madison/chat-tools';
import type { ModelErrorSignal } from '@madison/errors';
import { AI_HOST, HOME_DIR, TOOLS_HOST, WORK_DIR, ZERNIO_HOST } from './config.ts';
import type { Provider } from './ports.ts';

/**
 * The value each CLI gets as its API key. The CLIs refuse to start without one; the hook drops it and adds the real key,
 * so it is the same public text in every sandbox.
 */
const PLACEHOLDER_KEY = 'madison-sandbox-has-no-key';

/** One run of a CLI: argv, environment, files to write first (absolute paths), and the prompt, sent on stdin. */
export type CliRun = {
  argv: string[];
  env: Record<string, string>;
  files: { path: string; content: string; base64?: true }[];
  /** What goes on stdin for this prompt; without it, the prompt itself. */
  input?: (prompt: string) => string;
};

/** An image of the person's message. */
export type CliImage = { mediaType: string; base64: string };
const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** The images as files of the agent's folder, beside the brain's: nothing there is staged. */
const imageFiles = (images: readonly CliImage[]) =>
  images.map(({ mediaType, base64 }, i) => ({
    path: `${WORK_DIR}/images/${i + 1}.${EXTENSION[mediaType] ?? 'png'}`,
    content: base64,
    base64: true as const,
  }));

/**
 * The file in HOME where a CLI always loads instructions from: Madison's are written there before each run (layDefaults), over what an
 * earlier run left. Null: Claude Code, which reads CLAUDE.md and the skills in its folder by itself.
 */
export const INSTRUCTIONS: Record<Provider, string | null> = {
  claude: null,
  codex: `${HOME_DIR}/.codex/AGENTS.md`,
  gemini: `${HOME_DIR}/.gemini/GEMINI.md`,
};

export type CliInput = {
  provider: Provider;
  /** The run's address part (`/t/<token>`): the hook takes requests of this run only. */
  runPath: string;
  /** The CLI session to resume; null starts a new one (Claude: with `newSessionId`). */
  resume: string | null;
  newSessionId: string;
  model?: string;
  /** A job's result schema: the CLI answers with JSON that fits it (structured output, as madison-agentd runs a job). */
  resultSchema?: Record<string, unknown>;
  /** A chat: Madison's own tools (web_fetch) as the `madison` MCP server, served by the hook (web-mcp.ts). A job has none. */
  tools?: boolean;
  /** The images of the prompt: those of the message that starts the run, after the ones of earlier messages that a new session gets again. */
  images?: readonly CliImage[];
  /** A chat whose brain could not be opened for changes this time: its instructions say so. */
  readsOnly?: boolean;
  /** A chat in plan mode: its instructions say so. */
  plan?: boolean;
};

/** Where a Codex job's result schema is written for `--output-schema` (a job saves no HOME). */
const CODEX_SCHEMA_FILE = `${HOME_DIR}/.madison/result-schema.json`;

/** Where a run's model calls, Zernio calls and Madison's tools go: the placeholder hosts, with the run's path. */
function addresses(runPath: string): { ai: string; zernio: string; madison: string } {
  return {
    ai: `http://${AI_HOST}${runPath}`,
    zernio: `http://${ZERNIO_HOST}${runPath}/mcp`,
    madison: `http://${TOOLS_HOST}${runPath}/mcp`,
  };
}

/** The environment of every CLI: no secret, no update checks, no telemetry. */
function baseEnv(): Record<string, string> {
  return {
    HOME: HOME_DIR,
    LANG: 'C.UTF-8',
    // Claude Code takes bypassPermissions as root only inside a sandbox; the guard is the outbound hook.
    IS_SANDBOX: '1',
    DISABLE_AUTOUPDATER: '1',
    // Claude Code's own memory is a folder in HOME that every later turn of the chat would read, with no one's Publish.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    NO_UPDATE_NOTIFIER: '1',
  };
}

export function cliRun(input: CliInput): CliRun {
  const { ai, zernio, madison } = addresses(input.runPath);
  const model = input.model ? ['--model', input.model] : [];
  const tools = input.tools === true;
  const images = input.images ?? [];
  const pictures = imageFiles(images);
  const kind: RunKind = !tools ? 'job' : input.plan ? 'chat-plan' : input.readsOnly ? 'chat-reads-only' : 'chat';
  switch (input.provider) {
    case 'claude':
      return {
        argv: [
          'claude',
          '-p',
          '--output-format',
          'stream-json',
          // A message with images comes as Claude Code's own JSON line: the model gets them with the text.
          ...(images.length > 0 ? ['--input-format', 'stream-json'] : []),
          '--verbose',
          '--permission-mode',
          'bypassPermissions',
          '--strict-mcp-config',
          '--mcp-config',
          JSON.stringify({
            mcpServers: { zernio: { type: 'http', url: zernio }, ...(tools ? { madison: { type: 'http', url: madison } } : {}) },
          }),
          // The settings, CLAUDE.md and skills of the agent's folder only, as madison-agentd: HOME is kept between the chat's turns,
          // and what one turn leaves there sets nothing for the next.
          '--setting-sources',
          'project',
          '--append-system-prompt',
          cloudNote({ kind, tools: tools ? CHAT_TOOLS : [] }),
          // Claude Code's own WebFetch reads from the sandbox, which has no Internet: a chat reads pages with web_fetch. Its
          // own question and plan tools have nobody to ask in this mode: a chat asks with ask_question and plans with propose_plan (cloudNote).
          '--disallowedTools',
          'WebFetch,AskUserQuestion,EnterPlanMode,ExitPlanMode',
          ...(input.resume ? ['--resume', input.resume] : ['--session-id', input.newSessionId]),
          ...model,
          // As the agent SDK's outputFormat: the answer comes as the result's structured_output.
          ...(input.resultSchema ? ['--json-schema', JSON.stringify(input.resultSchema)] : []),
        ],
        env: { ...baseEnv(), ANTHROPIC_BASE_URL: `${ai}/anthropic`, ANTHROPIC_API_KEY: PLACEHOLDER_KEY },
        files: [],
        ...(images.length > 0
          ? {
              input: (prompt) =>
                `${JSON.stringify({
                  type: 'user',
                  message: {
                    role: 'user',
                    content: [
                      ...images.map(({ mediaType, base64 }) => ({
                        type: 'image',
                        source: { type: 'base64', media_type: mediaType, data: base64 },
                      })),
                      { type: 'text', text: prompt },
                    ],
                  },
                })}\n`,
            }
          : {}),
      };
    case 'codex':
      return {
        argv: [
          'codex',
          'exec',
          '--json',
          '--skip-git-repo-check',
          '--dangerously-bypass-approvals-and-sandbox',
          // Codex's built-in OpenAI provider ignores OPENAI_BASE_URL once signed in and tries a WebSocket first: a provider
          // of its own sends every model call to the hook over HTTP, with the placeholder key.
          '-c',
          'model_provider="madison"',
          '-c',
          `model_providers.madison={name="Madison",base_url=${JSON.stringify(`${ai}/openai/v1`)},env_key="OPENAI_API_KEY",wire_api="responses"}`,
          '-c',
          `mcp_servers.zernio.url=${JSON.stringify(zernio)}`,
          // A held call answers at once (the run parks); the longest is launch_chat (LAUNCH_SHOW_MS, 57 s).
          ...(tools ? ['-c', `mcp_servers.madison.url=${JSON.stringify(madison)}`, '-c', 'mcp_servers.madison.tool_timeout_sec=60'] : []),
          '-c',
          `features.code_mode.${codexDirectTools(['zernio', ...(tools ? ['madison'] : [])], ['functions'])}`,
          // The provider's web search is refused by the hook (model-body.ts): Codex must not declare it.
          '-c',
          'web_search="disabled"',
          '-c',
          'tools.web_search=false',
          '-c',
          `developer_instructions=${JSON.stringify(input.resultSchema ? `${CODEX_JOB_NOTE}\n\n${CODEX_TOOLS_NOTE}` : CODEX_TOOLS_NOTE)}`,
          ...model,
          // A job: its last answer fits the result schema (strict as forModel gives it, the same schema madison-agentd
          // sends Codex), with the job's note added to the instructions.
          ...(input.resultSchema ? ['--output-schema', CODEX_SCHEMA_FILE] : []),
          ...(input.resume ? ['resume'] : []),
          // With `=`: the flag of a new session takes every word that follows it.
          ...pictures.map(({ path }) => `--image=${path}`),
          ...(input.resume ? [input.resume] : []),
          '-',
        ],
        env: { ...baseEnv(), OPENAI_API_KEY: PLACEHOLDER_KEY },
        files: [...(input.resultSchema ? [{ path: CODEX_SCHEMA_FILE, content: JSON.stringify(input.resultSchema) }] : []), ...pictures],
      };
    case 'gemini':
      return {
        argv: [
          'gemini',
          '--output-format',
          'stream-json',
          '--yolo',
          ...(input.resume ? ['--resume', input.resume] : []),
          '--model',
          input.model ?? GEMINI_DEFAULT_MODEL,
          '-p',
          '',
        ],
        env: { ...baseEnv(), GOOGLE_GEMINI_BASE_URL: `${ai}/google-ai-studio`, GEMINI_API_KEY: PLACEHOLDER_KEY },
        // The CLI (0.74.1) has no flag for an image, and `@file` skips one ("not explicitly requested"): its own read_file gives it to the model.
        ...(pictures.length > 0
          ? {
              input: (prompt) =>
                `This message comes with ${pictures.length === 1 ? 'an image' : `${pictures.length} images`}. Before you answer, read ${pictures.length === 1 ? 'it' : 'each'} with read_file: ${pictures.map(({ path }) => path).join(', ')}\n\n${prompt}`,
            }
          : {}),
        files: [
          ...pictures,
          // With no variable in it, and written before each run (as self-hosted's, gemini-config.ts): the CLI reads this file or, without
          // it, the one in HOME. So no chat sets the model or the endpoint of another.
          { path: `${HOME_DIR}/.gemini/.env`, content: '# Written by Madison before each run.\n' },
          {
            path: `${HOME_DIR}/.gemini/settings.json`,
            content: `${JSON.stringify(
              {
                // As madison-agentd's: the sign-in by key, no folder trust, no scan of the working folder.
                ...GEMINI_BASE_SETTINGS,
                // A person waits for a chat: 3 tries of a call take about 15 seconds, the usual 10 more than 3 minutes. A job can wait.
                ...(tools ? { general: { ...GEMINI_BASE_SETTINGS.general, maxAttempts: 3 } } : {}),
                mcpServers: { zernio: { httpUrl: zernio }, ...(tools ? { madison: { httpUrl: madison } } : {}) },
                // Gemini's own web tools reach the Internet from the sandbox or through the provider, and both are refused:
                // a chat reads pages with Madison's web_fetch. Its fetch goes by its class name: the CLI (0.74.1) checks an MCP
                // tool's plain name too, so `web_fetch` would also hide Madison's `mcp_madison_web_fetch`.
                tools: { exclude: ['WebFetchTool', 'google_web_search'] },
              },
              null,
              2,
            )}\n`,
          },
        ],
      };
  }
}

/**
 * A job's message: the prompt as the Workflow built it. Gemini has no structured output, so, as madison-agentd sends a
 * Gemini job, the job's note and the schema's JSON instructions come first; the other CLIs get the schema as a flag.
 */
export function jobMessage(provider: Provider, prompt: string, resultSchema: Record<string, unknown>): string {
  return provider === 'gemini' ? `${GEMINI_JOB_NOTE}\n\n${jsonInstructions(resultSchema)}\n\n${prompt}` : prompt;
}

/**
 * The JSON of a job's answer, as madison-agentd reads it: Claude Code's structured output; Codex's last answer as JSON;
 * Gemini's answer text (its pieces joined) read for its JSON object. Null when there is none.
 */
export function jobAnswer(provider: Provider, out: { structured: unknown; texts: string[] }): unknown {
  if (provider === 'claude') return out.structured ?? null;
  if (provider === 'codex') {
    const last = out.texts.at(-1);
    if (last === undefined) return null;
    try {
      return JSON.parse(last);
    } catch {
      return null;
    }
  }
  // Gemini's stream-json sends the answer in pieces (`delta`): joined as they came, they are the text after the last tool
  // call (runCli clears it at each call), which madison-agentd reads whole.
  return jsonAnswer(out.texts.join(''));
}

/** What one line of a CLI's JSON output says: text of Madison's answer, the CLI's session id, or the end of the turn. */
export type CliEvent = {
  text?: string;
  sessionId?: string;
  done?: boolean;
  /** The turn failed: what the provider or the CLI said, raw. It picks the person's text and goes to the log; nobody reads it in a chat. */
  error?: ModelErrorSignal;
  /** The CLI says that the run ended well: an error that it told before is over. */
  succeeded?: boolean;
  structured?: unknown;
  /** Gemini called a tool: the answer is the text after the last call, as madison-agentd reads it. */
  toolCall?: boolean;
  /** Codex began a call, or ended one that has no step in the chat: the line says that something was done, and nothing else. */
  acts?: true;
  /** Codex tells an error of its own as an item: no work, when it is the only item of the turn. */
  notice?: true;
  /** Codex answers or thinks, also in a line with no text yet. */
  speaks?: true;
  /** What the model thought before its text or its calls, when the provider gives it. */
  thinking?: string;
  /** The tool calls of this line, and the results of calls: `id` is the CLI's own, good inside one run only. */
  calls?: CliCall[];
  results?: CliResult[];
};

export type CliCall = { id: string; name: string; input: Record<string, unknown> };
export type CliResult = { id: string; content: string; isError: boolean };

/** The names that the chat knows (ToolCall.tsx) for the shell and file tools of the Gemini CLI. */
const GEMINI_NAMES: Record<string, string> = { run_shell_command: 'Bash', read_file: 'Read', write_file: 'Write', replace: 'Edit' };
/** `mcp_zernio_call_tool` of Gemini is `mcp__zernio__call_tool` of the other CLIs. */
const geminiName = (name: string): string =>
  Object.hasOwn(GEMINI_NAMES, name) ? GEMINI_NAMES[name]! : name.replace(/^mcp_(zernio|madison)_(?=[^_])/, 'mcp__$1__');

/** The text parts of a tool's result: a string, or a list of content blocks. */
const resultText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .flatMap((part) => {
            const block = record(part);
            return block?.type === 'text' ? [str(block.text) ?? ''] : block?.type === 'image' ? ['[image]'] : [];
          })
          .join('\n')
      : '';

/** The tool call of a Codex item that ended, with its result; null for any other item. */
function codexStep(item: Record<string, unknown>): { call: CliCall; result: CliResult } | null {
  const id = str(item.id);
  if (!id) return null;
  const failed = item.status === 'failed' || item.status === 'declined';
  const step = (name: string, input: Record<string, unknown>, content: string, isError = failed) => ({
    call: { id, name, input },
    result: { id, content, isError },
  });
  if (item.type === 'mcp_tool_call') {
    const error = str(record(item.error)?.message);
    const content = error ?? resultText(record(item.result)?.content);
    return step(`mcp__${str(item.server)}__${str(item.tool)}`, record(item.arguments) ?? {}, content, failed || error !== undefined);
  }
  if (item.type === 'command_execution') return step('Bash', { command: str(item.command) ?? '' }, str(item.aggregated_output) ?? '');
  if (item.type === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const files = changes.flatMap((change) => str(record(change)?.path) ?? []).join(', ');
    return step('Edit files', { files }, '');
  }
  return null;
}

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
/** A session's id goes into the next command line: only a plain one counts. */
const sessionId = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(v) ? v : undefined);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Reads one line of output; null for a line that is not JSON or says nothing Madison shows. */
export function parseLine(provider: Provider, line: string): CliEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const e = record(raw);
  if (!e) return null;
  // What a helper agent of Claude Code says and does is not Madison's: its answer comes back as the result of the call that started it.
  if (provider === 'claude' && typeof e.parent_tool_use_id === 'string') return null;
  const out: CliEvent = {};
  if (provider === 'claude') {
    if (e.type === 'system' && e.subtype === 'init') out.sessionId = sessionId(e.session_id);
    if (e.type === 'assistant') {
      const content = record(e.message)?.content;
      const text = Array.isArray(content)
        ? content.flatMap((c) => (record(c)?.type === 'text' ? [str(record(c)?.text) ?? ''] : [])).join('')
        : '';
      // The CLI's own message for a refused call holds the provider's whole answer: it is the error, not Madison's words.
      if (e.is_api_error_message === true)
        out.error = { status: num(e.api_error_status), type: str(e.api_error_type) ?? str(e.error), text: text || null };
      else {
        if (text) out.text = text;
        const parts: unknown[] = Array.isArray(content) ? content : [];
        const blocks = parts.map(record).filter((block) => block !== null);
        const thinking = blocks.flatMap((block) => (block.type === 'thinking' ? (str(block.thinking) ?? []) : [])).join('\n\n');
        if (thinking) out.thinking = thinking;
        const calls = blocks.flatMap((block) => {
          const [id, name] = [str(block.id), str(block.name)];
          return block.type === 'tool_use' && id && name ? [{ id, name, input: record(block.input) ?? {} }] : [];
        });
        if (calls.length > 0) out.calls = calls;
      }
    }
    if (e.type === 'user') {
      const content = record(e.message)?.content;
      const results = (Array.isArray(content) ? content : []).flatMap((c) => {
        const block = record(c);
        const id = str(block?.tool_use_id);
        return block?.type === 'tool_result' && id ? [{ id, content: resultText(block.content), isError: block.is_error === true }] : [];
      });
      if (results.length > 0) out.results = results;
    }
    if (e.type === 'result') {
      out.done = true;
      out.sessionId = sessionId(e.session_id);
      if (e.is_error === true)
        out.error = { status: num(e.api_error_status), type: str(e.api_error_type) ?? str(e.subtype), text: str(e.result) ?? null };
      else if (e.is_error === false && e.subtype === 'success') out.succeeded = true;
      if (e.structured_output !== undefined) out.structured = e.structured_output;
    }
  } else if (provider === 'codex') {
    if (e.type === 'thread.started') out.sessionId = sessionId(e.thread_id);
    const item = record(e.item);
    if (e.type === 'item.completed' && item?.type === 'agent_message') out.text = str(item.text);
    if (e.type === 'item.completed' && item?.type === 'reasoning') out.thinking = str(item.text);
    const step = e.type === 'item.completed' && item ? codexStep(item) : null;
    if (step) {
      out.calls = [step.call];
      out.results = [step.result];
    }
    if (item?.type === 'error') out.notice = true;
    else if (item?.type === 'agent_message' || item?.type === 'reasoning') out.speaks = true;
    else if (item) out.acts = true;
    if (e.type === 'turn.completed') out.done = out.succeeded = true;
    if (e.type === 'turn.failed' || e.type === 'error') {
      out.done = true;
      out.error = { text: str(record(e.error)?.message) ?? str(e.message) ?? null };
    }
  } else {
    if (e.type === 'init') out.sessionId = sessionId(e.session_id);
    if (e.type === 'message' && e.role === 'assistant') out.text = str(e.content);
    if (e.type === 'tool_use') out.toolCall = true;
    const id = str(e.tool_id);
    if (e.type === 'tool_use' && id) out.calls = [{ id, name: geminiName(str(e.tool_name) ?? 'tool'), input: record(e.parameters) ?? {} }];
    if (e.type === 'tool_result' && id) {
      const isError = e.status === 'error';
      out.results = [{ id, content: (isError ? str(record(e.error)?.message) : undefined) ?? str(e.output) ?? '', isError }];
    }
    if (e.type === 'result') {
      out.done = true;
      if (e.status === 'error') out.error = { type: str(record(e.error)?.type), text: str(record(e.error)?.message) ?? null };
    }
  }
  return Object.values(out).some((v) => v !== undefined) ? out : null;
}
