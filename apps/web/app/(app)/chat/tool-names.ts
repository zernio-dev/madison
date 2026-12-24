/** How the chat names a tool call. Pure, so the transcript can use it without React. */

interface ToolCallish {
  name: string;
  input: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = (name: string): string[] => name.split(/[_\-\s]+/).filter(Boolean);
const stem = (word: string): string => word.toLowerCase().replace(/s$/, '');
const sentence = (parts: string[]): string => {
  const joined = parts.join(' ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
};

/** A tool name or an operationId in words: `posts_create`, `listAdAccountCampaigns`. */
const spaced = (name: string): string =>
  name.replace(/([a-z0-9])([A-Z])/g, (_, before: string, capital: string) => `${before}_${capital.toLowerCase()}`);

/**
 * An MCP tool that runs another by name: `call_tool({ name, arguments })` of the Zernio MCP v1, and
 * `call_operation({ operation_id, arguments })` of v2, whose arguments may be left out.
 * Any other tool is not a gateway, also when its arguments have these names: a card must show the call that runs.
 */
function gatewayCall({ name: tool, input }: ToolCallish): { name: string; arguments: Record<string, unknown> } | null {
  if (tool.endsWith('__call_operation') && typeof input.operation_id === 'string' && input.operation_id)
    return { name: spaced(input.operation_id), arguments: isRecord(input.arguments) ? input.arguments : {} };
  return tool.endsWith('__call_tool') && typeof input.name === 'string' && input.name && isRecord(input.arguments)
    ? { name: input.name, arguments: input.arguments }
    : null;
}

/** `ad_campaigns_list_ad_campaigns` reads as `List ad campaigns`: a resource group its own action repeats is dropped. */
export function humanizeToolName(name: string): string {
  const parts = words(name);
  for (let group = 1; group < parts.length - 1; group++) {
    const rest = parts.slice(group + 1);
    if (rest.length >= group && parts.slice(0, group).every((word, index) => stem(word) === stem(rest[index])))
      return sentence(parts.slice(group));
  }
  return sentence(parts);
}

const titleCase = (name: string): string =>
  words(name)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/** `mcp__zernio__call_tool({ name: 'posts_create_post' })` is `{ server: 'Zernio', title: 'Create post' }`; a v2 operationId reads the same way; any other tool keeps its name. */
export function describeTool({ name, input }: ToolCallish): { server: string | null; title: string } {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  if (!server || !tool) return { server: null, title: name };
  return { server: titleCase(server), title: humanizeToolName(gatewayCall({ name, input })?.name ?? tool) };
}

/** `Zernio · Create post` for an MCP tool, the name for any other. */
export function toolLabel(call: ToolCallish): string {
  const { server, title } = describeTool(call);
  return server ? `${server} · ${title}` : title;
}

/** Madison's own tools among a session's tools, by their own names: `mcp__madison__render_chart` is `render_chart`. */
export const customToolNames = (tools: string[]): string[] =>
  tools
    .flatMap((tool) => (tool.startsWith('mcp__madison__') ? [tool.slice('mcp__madison__'.length)] : []))
    .sort((a, b) => a.localeCompare(b));

/** Madison's own tool that draws a chart in the reply; its input is the chart. */
export const CHART_TOOL = 'mcp__madison__render_chart';

/** Madison's own tool that publishes a report to the conversation; its input is the report, its result names the id and revision. */
export const REPORT_TOOL = 'mcp__madison__publish_report';

/** Madison's own tool that proposes an ad rule; its input is the rule, and only a person saves it. */
export const RULE_TOOL = 'mcp__madison__propose_rule';

/** The tools whose name says nothing of what they are about. */
const STEPS: Record<string, string> = {
  [CHART_TOOL]: 'Drawing a chart',
  [REPORT_TOOL]: 'Writing the report',
  [RULE_TOOL]: 'Preparing a rule',
  mcp__madison__read_records: 'Reading your data',
  mcp__madison__sync_codebase: 'Reading your code',
  mcp__madison__web_fetch: 'Reading a web page',
  mcp__madison__read_file: 'Reading a file',
  mcp__madison__launch_chat: 'Starting a chat',
  Read: 'Reading a file',
  Grep: 'Searching the files',
  Glob: 'Searching the files',
  Write: 'Writing a file',
  Edit: 'Writing a file',
  MultiEdit: 'Writing a file',
  NotebookEdit: 'Writing a file',
  WebFetch: 'Reading a web page',
  WebSearch: 'Searching the web',
  Agent: 'Working with a subagent',
  Task: 'Working with a subagent',
  TodoWrite: 'Planning the steps',
};

const verbs = (list: string) => new Set(list.split(' '));
const READS = verbs('list get read fetch show export describe');
const CHANGES = verbs(
  'create update edit set change add remove delete pause resume activate enable disable duplicate replace attach detach apply assign archive unarchive publish unpublish',
);
/** Verbs that get no words. The first verb of a name decides, so that the "update" of `validateAdUpdate` is no change. */
const OTHERS = verbs(
  'search find query browse discover check download lookup validate preview estimate backtest generate verify send reply like unlike hide unhide pin unpin mark approve reject decline submit cancel schedule start stop run retry sync boost bulk connect disconnect upload import move reorder link unlink dismiss invite revoke withdraw vote block unblock',
);
const VERBS = new Set([...READS, ...CHANGES, ...OTHERS]);
/** A name with one of these gets no words: a forecast, a check, how much was used, or what others have. */
const UNSURE =
  /\b(estimates?|forecasts?|previews?|validation|checks?|audit|dry|jobs?|usage|addon|catalog|metadata|library|competitors?|reddit|commercial)\b/;

/** What a call is about, by the words of its name; the first that fits, so that the comments of a post are comments. */
const SUBJECTS: ReadonlyArray<[RegExp, string]> = [
  [/\b(insight|analytic|metric|performance|scorecard|result)s?\b/, 'results'],
  [/\bconversions?\b/, 'conversions'],
  [/\bkeywords?\b/, 'keywords'],
  [/\baudiences?\b/, 'audiences'],
  [/\blead forms?\b/, 'lead forms'],
  [/\bcreatives?\b/, 'ad creatives'],
  [/\bad sets?\b/, 'ad sets'],
  [/\bad groups?\b/, 'ad groups'],
  [/\balerts?\b/, 'alerts'],
  [/\bautomations?\b/, 'automations'],
  [/\b(?<!value |forwarding )rules?\b/, 'rules'],
  [/\bcampaigns?\b/, 'campaigns'],
  [/\b(callout|sitelink|structured snippet)s?\b/, 'ad accounts'],
  [/\bcomments?\b/, 'comments'],
  [/\b(message|conversation)s?\b/, 'messages'],
  [/\bposts?\b/, 'posts'],
  [/\broutines?\b/, 'routines'],
  [/\bads?\b(?! accounts?)/, 'ads'],
  [/\bad accounts?\b/, 'ad accounts'],
  [/\baccounts?\b/, 'accounts'],
];
/** Madison prepares a change of one of these, and a person confirms it later. Any other change is made while its call runs. */
const PREPARED = new Set([
  'conversions',
  'keywords',
  'audiences',
  'ad creatives',
  'ad sets',
  'ad groups',
  'campaigns',
  'lead forms',
  'ads',
  'ad accounts',
]);
/** A change of these is made as soon as a person allows it, although their names have a word of the ones above. */
const AT_ONCE: ReadonlyArray<[RegExp, string]> = [
  [/\bcreator campaigns?\b/, 'creator campaigns'],
  [/\btest leads?\b/, 'test leads'],
];
const subjectOf = (name: string) => SUBJECTS.find(([pattern]) => pattern.test(name))?.[1];

/** What Madison does while a tool runs, in plain words; null when they are not known. Nothing of the call itself is in them. */
export function toolStep(call: ToolCallish): string | null {
  if (Object.hasOwn(STEPS, call.name)) return STEPS[call.name];
  const tool = /^mcp__.+?__(.+)$/.exec(call.name)?.[1];
  if (!tool) return null;
  const name = words(spaced(gatewayCall(call)?.name ?? tool))
    .join(' ')
    .toLowerCase();
  if (UNSURE.test(name)) return null;
  const parts = name.split(' ');
  // The "set" of an ad set is no verb.
  const at = parts.findIndex((word, index) => VERBS.has(word) && !(word === 'set' && parts[index - 1] === 'ad'));
  if (at < 0 || OTHERS.has(parts[at])) return null;
  // After the verb first: `ad_campaigns_update_ad` is about an ad.
  const subject = AT_ONCE.find(([pattern]) => pattern.test(name))?.[1] ?? subjectOf(parts.slice(at + 1).join(' ')) ?? subjectOf(name);
  if (!subject) return null;
  if (READS.has(parts[at])) return `Reading your ${subject}`;
  return `${PREPARED.has(subject) ? 'Preparing' : 'Making'} a change to your ${subject}`;
}

/** The `{"reportId","revision"}` a `publish_report` result opens with, before its sentence for Madison. */
export function publishedReport(content: string): { reportId: string; revision: number } | null {
  const [json] = /\{[^{}]*\}/.exec(content) ?? [];
  if (!json) return null;
  try {
    const { reportId, revision } = JSON.parse(json) as Record<string, unknown>;
    return typeof reportId === 'string' && /^[0-9a-f]{24}$/.test(reportId) && typeof revision === 'number' ? { reportId, revision } : null;
  } catch {
    return null;
  }
}

const GATEWAY_FIELDS: ReadonlySet<string> = new Set(['name', 'operation_id', 'arguments']);

/** What the tool is called with: a gateway's inner arguments when it is called with nothing else, otherwise its whole input. */
export function toolArguments({ name, input }: ToolCallish): Record<string, unknown> {
  const inner = gatewayCall({ name, input })?.arguments;
  const plain = Object.keys(input).every((key) => GATEWAY_FIELDS.has(key)) && !('name' in input && 'operation_id' in input);
  return inner && plain && (input.arguments === undefined || isRecord(input.arguments)) ? inner : input;
}
