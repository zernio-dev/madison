// Anthropic's web search in the cloud: the one provider-side tool a model request may declare. Claude Code's
// WebSearch sends it in a request of its own. It runs at Anthropic on the workspace's own key, which pays its fee. A search's
// queries leave Madison, so each run of a chat turn has a budget (`webSearchesPerTurn`, 5 by default) that the hook
// enforces: it sets the tool's `max_uses` to what is left (Anthropic then runs no more searches in that request), holds that
// many until the answer ends, and gives back what the answer's usage (`server_tool_use.web_search_requests`) says was not
// used. An answer whose usage cannot be read keeps all it held: the budget errs on the safe side. A job gets no search.
// OpenAI's and Gemini's web search stay refused (model-body.ts).

/** The one tool type allowed: Anthropic's basic web search. Newer versions run code at Anthropic and stay refused. */
export const WEB_SEARCH_TYPE = 'web_search_20250305';
/** For the model, which goes on. The person sees a search like any other step (workspace.ts reads these words). */
export const SEARCHES_USED =
  'Madison allows a set number of web searches in one answer, and this answer used them all. This is no error: go on with what you found, and read pages with web_fetch.';
/** Its fields, as Anthropic documents them; any other is refused. */
const WEB_SEARCH_FIELDS = new Set(['type', 'name', 'max_uses', 'allowed_domains', 'blocked_domains', 'user_location', 'cache_control']);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Why a web search declaration is refused, or null. */
export function webSearchToolProblem(tool: Record<string, unknown>): string | null {
  if (tool.type !== WEB_SEARCH_TYPE)
    return `The tool type ${String(tool.type).slice(0, 40)} runs at the provider and is not available here.`;
  const other = Object.keys(tool).find((k) => !WEB_SEARCH_FIELDS.has(k));
  if (other) return `The web search field ${other.slice(0, 40)} is not available here.`;
  if (tool.name !== 'web_search') return 'The web search tool is named web_search.';
  if (tool.max_uses !== undefined && !(Number.isSafeInteger(tool.max_uses) && (tool.max_uses as number) >= 1))
    return 'max_uses is a whole number, 1 or more.';
  return null;
}

/** The request's web search declarations (Anthropic, at its root `tools`). */
export function webSearchTools(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body.tools)) return [];
  return body.tools.filter((t): t is Record<string, unknown> => isRecord(t) && t.type === WEB_SEARCH_TYPE);
}

/** How many searches the request asks for: its `max_uses`, or all the run has left when it sets none (Anthropic would not stop). */
export const searchesAsked = (tool: Record<string, unknown>): number =>
  typeof tool.max_uses === 'number' ? tool.max_uses : Number.MAX_SAFE_INTEGER;

const USED = /"web_search_requests"\s*:\s*(\d{1,6})/g;
const STOP = /"type"\s*:\s*"message_stop"/;

/**
 * The answer with its body passed on as it comes, read on the way for the searches it used: the largest
 * `web_search_requests` in it (a stream sends the running total). `done(used)` gets that number when the body ended, or
 * null when it did not (an error, a cancel) or held no usage.
 */
export function meterSearches(res: Response, done: (used: number | null) => void): Response {
  if (!res.body) {
    done(null);
    return res;
  }
  const decoder = new TextDecoder();
  // A stream's last usage comes in its last message_delta: a stream that ends with no message_stop (an error event, a cut)
  // may have run searches that it never reported, so it gives nothing back. A JSON body is whole.
  const stream = (res.headers.get('content-type') ?? '').includes('text/event-stream');
  let stopped = false;
  let tail = '';
  let used: number | null = null;
  let reported = false;
  const report = (value: number | null) => {
    if (reported) return;
    reported = true;
    done(value);
  };
  const scan = (text: string) => {
    const window = tail + text;
    for (const m of window.matchAll(USED)) used = Math.max(used ?? 0, Number(m[1]));
    if (STOP.test(window)) stopped = true;
    // Enough to hold a match cut between two chunks.
    tail = window.slice(-64);
  };
  // `cancel` of a transformer is in the Streams standard and in Workers; a variable keeps the older lib types quiet.
  const transformer = {
    transform(chunk: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>) {
      scan(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
    flush() {
      scan(decoder.decode());
      report(stream && !stopped ? null : used);
    },
    cancel() {
      report(null);
    },
  };
  const metered = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(transformer));
  return new Response(metered, { status: res.status, statusText: res.statusText, headers: res.headers });
}
