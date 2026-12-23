// What a model request may ask the provider to do. A model API can fetch from the Internet for the caller (a remote MCP
// server, web fetch and search, a URL context, an image or a file by its URL) and can name objects stored at the provider
// (files, stored responses and prompts, caches). A fetch would let the sandbox's data leave to any host, and a stored
// object is outside what Madison checks and keeps for the workspace. So the hook passes a model request only when
// its JSON asks for none of these: the model reads the text, images and tool results in the request, and calls the tools
// the CLI declares.
//
// One provider-side tool is let through: Anthropic's web search (web-search.ts), which the hook holds to a budget per run.
//
// The check reads the request's own fields and its content blocks. It does not read what the model or a tool wrote:
// tool schemas, a tool call's arguments and a function's answer are data for the model, not orders to the provider (a
// Zernio message with a `{type: "url"}` button must not stop the chat). Content inside a tool result is read.

import { geminiConfig } from './model-usage.ts';
import type { GatewayProvider } from './config.ts';
import { MAX_BODY_VALUES } from './request-body.ts';
import { WEB_SEARCH_TYPE, webSearchToolProblem } from './web-search.ts';

/** Fields that make the provider fetch, or name an object stored at the provider. Any provider. */
const REFUSED_KEYS = new Set([
  'mcp_servers',
  'container',
  'previous_response_id',
  'conversation',
  'cachedcontent',
  'cached_content',
  'file_id',
  'fileid',
  'file_url',
  'fileuri',
  'file_uri',
  'filedata',
  'web_search_options',
  'tool_resources',
]);
/** Fields that name a stored object when they hold an `id`: OpenAI's stored prompt and a stored audio answer. */
const REFUSED_WITH_ID = new Set(['prompt', 'audio']);
/** Content kinds that name a URL or a stored object. */
const REFUSED_TYPES = new Set(['url', 'file', 'item_reference']);

/** The tool kinds each provider's CLI declares: its own functions. A provider-side tool (search, fetch, MCP, code) is refused. */
const TOOL_TYPES: Record<GatewayProvider, ReadonlySet<string | undefined>> = {
  // Claude Code's tools are custom tools: no `type`, or `custom`.
  anthropic: new Set([undefined, 'custom']),
  // Codex: functions, free-form tools, the local shell, its tool search (`execution: client`) and namespaces of these, all
  // run in the sandbox.
  openai: new Set(['function', 'custom', 'local_shell', 'tool_search', 'namespace']),
  'google-ai-studio': new Set(),
};
/** Gemini declares functions only. */
const GEMINI_TOOL_KEYS = new Set(['functionDeclarations', 'function_declarations']);

/** OpenAI input items that declare tools (Codex sends its tools in these, not at the root). */
const TOOL_ITEMS = new Set(['additional_tools', 'tool_search_output']);

/** Tool-call blocks whose `input` holds the model's arguments. */
const TOOL_CALL_TYPES = new Set(['tool_use', 'server_tool_use', 'mcp_tool_use']);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInline = (v: unknown): boolean => typeof v === 'string' && /^data:/i.test(v.trim());

/**
 * True when this field of `record` is the model's or a tool's own data, which the check does not read. Each rule holds for
 * one provider and one place only: the request's root is always read.
 */
function isToolData(provider: GatewayProvider, record: Record<string, unknown>, key: string, parentKey: string | null): boolean {
  // The tool declarations, checked by kind before: their schemas may name any property.
  if (parentKey === null) return key === 'tools';
  if (provider === 'anthropic')
    // A tool call's arguments, in a content block of a message.
    return parentKey === 'content' && key === 'input' && typeof record.type === 'string' && TOOL_CALL_TYPES.has(record.type);
  if (provider === 'google-ai-studio')
    // A function call's arguments and a function's answer, in a part (the answer's own `parts` are content, and are read).
    return (key === 'args' && parentKey === 'functionCall') || (key === 'response' && parentKey === 'functionResponse');
  // OpenAI: the tools that an input item declares, checked by kind (toolsProblem) before.
  return parentKey === 'input' && key === 'tools' && typeof record.type === 'string' && TOOL_ITEMS.has(record.type);
}

/** Why a list of tool declarations is refused: a kind that runs at the provider. Namespaces are read to the end. */
function toolsProblem(provider: GatewayProvider, tools: unknown, depth = 0): string | null {
  if (!Array.isArray(tools)) return '`tools` must be a list.';
  if (depth > 4) return 'Tool namespaces are nested too deep.';
  for (const tool of tools) {
    if (!isRecord(tool)) return 'Each tool is an object.';
    if (provider === 'google-ai-studio') {
      const other = Object.keys(tool).find((k) => !GEMINI_TOOL_KEYS.has(k));
      if (other) return `The tool ${other.slice(0, 40)} runs at the provider and is not available here.`;
      continue;
    }
    const type = tool.type;
    // Anthropic's web search, at the request's root only: the hook holds it to the turn's budget (web-search.ts).
    if (provider === 'anthropic' && depth === 0 && type === WEB_SEARCH_TYPE) {
      const problem = webSearchToolProblem(tool);
      if (problem) return problem;
      continue;
    }
    if ((type !== undefined && typeof type !== 'string') || !TOOL_TYPES[provider].has(type as string | undefined))
      return `The tool type ${String(type).slice(0, 40)} runs at the provider and is not available here.`;
    if (type === 'tool_search' && tool.execution !== 'client') return 'Tool search runs in the sandbox only.';
    if (type === 'namespace') {
      const inner = toolsProblem(provider, tool.tools, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

/** OpenAI models that search the web by their name alone, with no tool declared. */
const SEARCH_MODEL = /search|deep-research/i;

export const TOO_MANY_VALUES = 'The request is too deep or too large to check.';

/** Why the body is refused, or null when it may go on. */
export function modelBodyProblem(provider: GatewayProvider, body: unknown): string | null {
  if (!isRecord(body)) return 'A model request is one JSON object.';
  if (provider === 'openai' && typeof body.model === 'string' && SEARCH_MODEL.test(body.model))
    return 'A model that searches the web is not available here.';
  // A background response goes on at the provider after its answer: its tokens would pass the hook uncounted.
  if (provider === 'openai' && body.background !== undefined && body.background !== false)
    return 'A background response is not available here.';
  // More than one answer to one call: the token count reads one (no CLI asks for more).
  if (provider === 'openai' && body.n !== undefined && body.n !== 1) return 'Only one answer per call is available here.';
  if (
    provider === 'google-ai-studio' &&
    geminiConfig(body).some((c) => [c.candidateCount, c.candidate_count].some((n) => n !== undefined && n !== 1))
  )
    return 'Only one answer per call is available here.';
  if (body.tools !== undefined) {
    const problem = toolsProblem(provider, body.tools);
    if (problem) return problem;
  }
  // Every depth of the request and its content: messages, input items, parts, sources and tool results. Each list and object is counted
  // before anything of it is kept, and a plain value (a text, a number) is not kept: it has nothing inside to check.
  const stack: { value: object; parentKey: string | null }[] = [{ value: body, parentKey: null }];
  const keep = (value: unknown, parentKey: string | null) => {
    if (typeof value === 'object' && value !== null) stack.push({ value, parentKey });
  };
  let seen = 0;
  while (stack.length > 0) {
    const { value, parentKey } = stack.pop()!;
    if (Array.isArray(value)) {
      seen += value.length;
      if (seen > MAX_BODY_VALUES) return TOO_MANY_VALUES;
      for (const item of value) keep(item, parentKey);
      continue;
    }
    if (!isRecord(value)) continue;
    const keys = Object.keys(value);
    seen += keys.length;
    if (seen > MAX_BODY_VALUES) return TOO_MANY_VALUES;
    if (provider === 'openai' && parentKey === 'input' && typeof value.type === 'string' && TOOL_ITEMS.has(value.type)) {
      const problem = toolsProblem(provider, value.tools ?? []);
      if (problem) return problem;
    }
    // A source or a part that the provider would fetch by its URL, or a stored object (Anthropic's `type: url` and
    // `type: file` sources, OpenAI's item references).
    // OpenAI reads an input item with an id and no kind as such a reference.
    const reference = provider === 'openai' && parentKey === 'input' && value.type == null && value.role == null && 'id' in value;
    if (reference || (typeof value.type === 'string' && REFUSED_TYPES.has(value.type)))
      return 'A file, image or item by URL or by id is not available here: send its content.';
    for (const key of keys) {
      const inner = value[key];
      if (isToolData(provider, value, key, parentKey)) continue;
      const plain = key.toLowerCase();
      if (REFUSED_KEYS.has(plain)) return `The field ${key.slice(0, 40)} is not available here.`;
      if (REFUSED_WITH_ID.has(plain) && isRecord(inner) && 'id' in inner) return `A stored ${plain} is not available here.`;
      if (plain === 'image_url') {
        const url = isRecord(inner) ? inner.url : inner;
        if (!isInline(url)) return 'An image by URL is not available here: send it inline.';
      }
      keep(inner, key);
    }
  }
  return null;
}
