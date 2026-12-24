// The Zernio rule: which Zernio MCP calls Madison may make, through either gateway or as a direct
// tool. Pure code with no `node:` import and no SDK import, so the cloud outbound hook (infra/worker) runs this same rule;
// guard.ts re-exports it for the agent service.

import { caseClash } from './mcp-message.ts'
import { ZERNIO_STAGEABLE_WRITES } from './zernio-stageable-tools.ts'
import { ZERNIO_V1_ASK_WRITES, ZERNIO_V1_READS, ZERNIO_V1_REFUSED_WRITES } from './zernio-v1-tools.ts'
import {
  ZERNIO_V2_ASK_WRITES,
  ZERNIO_V2_JOB_READS,
  ZERNIO_V2_READS,
  ZERNIO_V2_REFUSED_WRITES,
  ZERNIO_V2_STAGEABLE_WRITES,
} from './zernio-v2-operations.ts'

export { ZERNIO_STAGEABLE_WRITES }

/**
 * The ads reads an unattended job may run (writes are create/update/pause/delete/apply…). Audiences are left out on
 * purpose: `ad_audiences_list_ad_audiences` has no paging, so one call on a big account could use up a job's budget.
 */
const ZERNIO_READ_TOOL = /^(ad_campaigns|ad_insights|ad_accounts|conversions)_(get|list|query|generate)_/
export const ZERNIO_TOOL_PREFIX = 'mcp__zernio__'
/** The v1 gateway: `name` and `arguments`. */
export const ZERNIO_GATEWAY = 'mcp__zernio__call_tool'
/** The v2 gateway: `operation_id` (camelCase, or the snake_case tool name) and `arguments` (path and query fields, and `body`). */
export const ZERNIO_V2_GATEWAY = 'mcp__zernio__call_operation'

/** Every v1 tool group that can change an ad account. A v1 tool outside these groups passes only when zernio-v1-tools.ts lists it. */
const ZERNIO_ADS_TOOL = /^(?:ad_|conversions_|messaging_ads_|reach_and_frequency_|tracking_tags_|product_catalogs_)/
/** An ads tool reads only when its verb, right after a known group, is a read. An unknown group is treated as a write. */
const ZERNIO_ADS_READ =
  /^(?:ad_accounts|ad_audiences|ad_campaigns|ad_campaign_results|ad_changes|ad_creatives|ad_insights|ad_rules|ad_targeting|conversions|messaging_ads|reach_and_frequency|tracking_tags|product_catalogs)_(?:get|list|query|generate|search|estimate)_/
const ZERNIO_CONFIRM_CHANGE = 'ad_changes_confirm_ad_change'
/** Discard and stage again touch only the staged change itself; none of them writes to an ad network. */
const ZERNIO_CHANGE_UPKEEP = ['ad_changes_discard_ad_change', 'ad_changes_restage_ad_change']
/** An edit keeps the id of the change, and a person approves an id: it could change between their look and their click. */
const ZERNIO_CHANGE_EDIT = 'ad_changes_update_ad_change'
/** Stage a failed change again: the answer is a new staged change. */
const ZERNIO_RESTAGE: ReadonlySet<string> = new Set(['ad_changes_restage_ad_change', 'restageAdChange', 'restage_ad_change'])
/** Flags that make a create or an update run as a dry run; with `stage` the API refuses them, so they are refused here with a clearer reason. */
const DRY_RUN_ARGUMENTS = ['validate_only', 'validateOnly', 'dry_run', 'dryRun']

export type ToolDecision = { behavior: 'allow' } | { behavior: 'deny'; message: string }
export const ALLOW: ToolDecision = { behavior: 'allow' }
export const deny = (message: string): ToolDecision => ({ behavior: 'deny', message })
/** `ask`: only after a staff member allows this exact call on the chat's Allow / Deny card. Whoever cannot show one refuses it. */
export type ZernioDecision = ToolDecision | { behavior: 'ask'; message: string }

/** The name the v2 server gives an operation's own tool: its operationId in snake_case. */
export const zernioV2ToolName = (operationId: string): string =>
  operationId
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()

/** `confirm` is for staff only; `upkeep` is discard and stage again; `edit` is a change of what is staged; `ask` is a write outside ads that staff approve; `money`, `deletes`, `connections` and `access` are the ones Madison never makes. */
type ZernioKind = 'confirm' | 'upkeep' | 'edit' | 'stageable' | 'read' | 'ask' | 'money' | 'deletes' | 'connections' | 'access'

const REFUSED_REASON: Partial<Record<ZernioKind, string>> = {
  money: 'it moves or commits money',
  deletes: 'it deletes or gives up something outside the ad account',
  connections:
    'it adds or finishes a connection, or answers with a login for one, which is for a person: Google and Meta ads on the Ad accounts page of Madison, everything else in Zernio',
  access: 'it changes who or what has access, or answers with a secret or a link that gives it',
}

/** Every v2 operation the guard knows, under both names the server takes. */
const ZERNIO_V2_KINDS: ReadonlyMap<string, ZernioKind> = new Map(
  (
    [
      ['confirm', ['confirmAdChange', 'createAdChangeConfirmations']],
      ['upkeep', ['deleteAdChange', 'restageAdChange']],
      ['edit', ['updateAdChange']],
      ['stageable', ZERNIO_V2_STAGEABLE_WRITES],
      ['read', ZERNIO_V2_READS],
      ['ask', ZERNIO_V2_ASK_WRITES],
      ...Object.entries(ZERNIO_V2_REFUSED_WRITES),
    ] as [ZernioKind, readonly string[]][]
  ).flatMap(([kind, ids]) =>
    ids.flatMap((id): [string, ZernioKind][] => [
      [id, kind],
      [zernioV2ToolName(id), kind],
    ]),
  ),
)
const ZERNIO_V2_JOB_NAMES: ReadonlySet<string> = new Set(ZERNIO_V2_JOB_READS.flatMap((id) => [id, zernioV2ToolName(id)]))
/** The v1 tools outside ads. */
const ZERNIO_V1_KINDS: ReadonlyMap<string, ZernioKind> = new Map(
  (
    [['read', ZERNIO_V1_READS], ['ask', ZERNIO_V1_ASK_WRITES], ...Object.entries(ZERNIO_V1_REFUSED_WRITES)] as [
      ZernioKind,
      readonly string[],
    ][]
  ).flatMap(([kind, names]) => names.map((name): [string, ZernioKind] => [name, kind])),
)

/** What the guard knows about a v1 tool; null when it knows nothing. */
function zernioV1Kind(name: string): ZernioKind | null {
  if (name === ZERNIO_CONFIRM_CHANGE) return 'confirm'
  if (ZERNIO_CHANGE_UPKEEP.includes(name)) return 'upkeep'
  if (name === ZERNIO_CHANGE_EDIT) return 'edit'
  if (ZERNIO_STAGEABLE_WRITES.includes(name)) return 'stageable'
  // The list first: an ads read that answers with a secret is refused by name.
  return ZERNIO_V1_KINDS.get(name) ?? (ZERNIO_ADS_READ.test(name) ? 'read' : null)
}

/** A tool name or operationId as the servers list them: another form (`ad-changes-confirm`, a space, a Cyrillic letter) is refused, not guessed at. The longest has 60. */
const ZERNIO_NAME = /^[A-Za-z0-9_]{1,100}$/

/**
 * An id, or another argument that names one object, must be plain: no path or query characters, as they are or encoded.
 * The servers match argument names loosely, so the key is compared without case, `_` and `-`.
 */
const ID_ARGUMENT = /id$|^(?:token|sharetoken|provider|platform|subreddit|email|index|templatename|slug|version|key|handle)$/
/** These hold a resource name (`locations/123`) or the caller's own label, and go in the request body. */
const BODY_ARGUMENT = /^(?:selectedlocationid|googleaccountid|externalid)$/
const NOT_PLAIN = /[/\\?#\x00-\x1f\x7f]|%(?:2e|2f|5c|3f|23)/i

/** The path fields of v2 operations whose names are not in ID_ARGUMENT. `name` is one of a library template only; elsewhere it is a title. */
const V2_PATH_ARGUMENT = /^(?:username|brandusername|user|contact|hashtag|host)$/
const V2_NOT_PLAIN = /[/\\?#%\x00-\x1f\x7f]/
/** Words in small letters are no id: Zernio has them in the same place of its paths (`/connections/invites`). */
const V2_WORDS = /^[a-z]+(?:-[a-z]+)*$/
const V2_ID_WORDS = /^(?:all|none|latest|default|[0-9a-f]{24})$/
/** Names of an id or a token that are never in a path, and may be a word: a folder `root`, a subreddit, a shop's own number, whose number a call shows. */
const V2_QUERY_NAME = /^(?:id|folderid|toolid|referenceid|scopeid|retailerid|parentnodeid|callerid|forwardcallerid)$/
/** An Outlook id is base64, which can hold `/`. It has no part of small letters only. */
const OUTLOOK_ID = /^(?=.{60,}$)(?!(?:.*\/)?[a-z-]*(?:\/|$))(?:[A-Za-z0-9+/_-]{4})*(?:[A-Za-z0-9+/_-]{2}==|[A-Za-z0-9+/_-]{3}=)?$/
const CONVERSION_ACTION = /^customers\/\d+\/conversionActions\/\d+$/
const CUSTOM_GOAL = /^customers\/\d+\/customConversionGoals\/\d+$/
const GOOGLE_REVIEW = /^[0-9a-f]{24}:accounts\/\d+\/locations\/\d+\/reviews\/[A-Za-z0-9_-]+$/
/** A field of the query, never of the path: a calendar's address holds `#`, a shop's own number and a comment's id hold anything. */
const QUERY_TEXT = /^[^\x00-\x1f\x7f]+$/
/** The v2 fields that may hold more than a plain id, by tool name and argument, each with the only other form that it takes. */
const V2_FORMS: Readonly<Record<string, Readonly<Record<string, RegExp>>>> = {
  get_email_draft: { draftid: OUTLOOK_ID },
  update_email_draft: { draftid: OUTLOOK_ID },
  send_email_draft: { draftid: OUTLOOK_ID },
  get_email_message: { messageid: OUTLOOK_ID },
  update_email_message: { messageid: OUTLOOK_ID },
  reply_to_email_message: { messageid: OUTLOOK_ID },
  forward_email_message: { messageid: OUTLOOK_ID },
  download_email_attachment: { messageid: OUTLOOK_ID, attachmentid: OUTLOOK_ID },
  get_message_attachment: { messageid: OUTLOOK_ID },
  get_email_thread: { threadid: OUTLOOK_ID },
  update_email_thread: { threadid: OUTLOOK_ID },
  update_tracking_conversion_action: { actionid: CONVERSION_ACTION },
  delete_tracking_conversion_action: { actionid: CONVERSION_ACTION },
  update_tracking_custom_goal: { goalid: CUSTOM_GOAL },
  delete_tracking_custom_goal: { goalid: CUSTOM_GOAL },
  get_tracking_metrics: { destinationid: CONVERSION_ACTION },
  create_review_reply: { reviewid: GOOGLE_REVIEW },
  list_calendar_events: { calendarid: QUERY_TEXT, icaluid: QUERY_TEXT },
  get_calendar_event: { calendarid: QUERY_TEXT, eventid: OUTLOOK_ID },
  list_calendar_event_instances: { calendarid: QUERY_TEXT, eventid: OUTLOOK_ID },
  update_calendar_event: { eventid: OUTLOOK_ID },
  create_calendar_event_rsvp: { eventid: OUTLOOK_ID },
  browse_ad_account_targeting: { parentnodeid: QUERY_TEXT },
  list_catalog_products: { retailerid: QUERY_TEXT },
  list_post_comments: { parentcommentid: QUERY_TEXT },
}

/** v1 has the values of the body next to those of the path. These ids of the body can be a word: the calendar `primary`, a voice. */
const V1_WORD_ID = /^(?:calendarid|voiceid|modelid)$/
/** The v1 tools publish an empty text as the default of these two. */
const V1_EMPTY_ID = /^(?:profileid|accountid)$/
/** As V2_FORMS, for v1, with names that the caller chooses and ids of Reddit, which can have letters only. */
const V1_FORMS: Readonly<Record<string, Readonly<Record<string, RegExp>>>> = {
  workflows_create_workflow: { entrynodeid: V2_WORDS },
  workflows_update_workflow: { entrynodeid: V2_WORDS },
  sms_create_sms_sender_id: { senderid: V2_WORDS },
  commerce_upsert_commerce_marketing_activity: { remoteid: V2_WORDS },
  commerce_add_commerce_marketing_engagement: { remoteid: V2_WORDS },
  files_upload_file: { parentid: V2_WORDS },
  files_create_folder: { parentid: V2_WORDS },
  reddit_get_reddit_post_comments: { postid: V2_WORDS, commentid: V2_WORDS },
  instagram_search_instagram_hashtag: { hashtag: QUERY_TEXT },
  conversion_audit_get_latest_conversion_audit: { host: QUERY_TEXT },
  email_get_email_draft: { draftid: OUTLOOK_ID },
  email_update_email_draft: { draftid: OUTLOOK_ID },
  email_send_email_draft: { draftid: OUTLOOK_ID },
  email_get_email_message: { messageid: OUTLOOK_ID },
  email_update_email_message: { messageid: OUTLOOK_ID },
  email_reply_email_message: { messageid: OUTLOOK_ID },
  email_forward_email_message: { messageid: OUTLOOK_ID },
  email_download_email_attachment: { messageid: OUTLOOK_ID, attachmentid: OUTLOOK_ID },
  email_get_email_thread: { threadid: OUTLOOK_ID },
  email_update_email_thread: { threadid: OUTLOOK_ID },
  calendar_list_calendar_events: { calendarid: QUERY_TEXT, icaluid: QUERY_TEXT },
  calendar_get_calendar_event: { calendarid: QUERY_TEXT, eventid: OUTLOOK_ID },
  calendar_list_calendar_event_instances: { calendarid: QUERY_TEXT, eventid: OUTLOOK_ID },
  calendar_update_calendar_event: { eventid: OUTLOOK_ID },
  calendar_rsvp_calendar_event: { eventid: OUTLOOK_ID },
  reviews_reply_to_inbox_review: { reviewid: GOOGLE_REVIEW },
  product_catalogs_list_ad_catalog_products: { retailerid: QUERY_TEXT },
}

/** Whether an id is empty or a word: with either one, the path is that of another call. A read may send an empty one for "no filter". */
const noId = (name: string, value: string, reads: boolean): boolean =>
  /(?:id|token)$/.test(name) &&
  !V2_QUERY_NAME.test(name) &&
  (value.trim() === '' ? !reads : V2_WORDS.test(value.trim()) && !V2_ID_WORDS.test(value))

function plainV1(name: string, value: unknown, reads: boolean): boolean {
  if (Array.isArray(value)) return value.every((item) => plainV1(name, item, reads))
  if (typeof value !== 'string') return true
  if (/^\.{1,2}$/.test(value) || NOT_PLAIN.test(value)) return false
  return V1_WORD_ID.test(name) || !noId(name, value, reads || V1_EMPTY_ID.test(name))
}

/** `name`: of the argument, in small letters. Each item of a list must be plain; an object is no id. */
function plainV2(name: string, value: unknown, reads: boolean): boolean {
  if (Array.isArray(value)) return value.every((item) => plainV2(name, item, reads))
  if (typeof value !== 'string') return !isRecord(value)
  if (/^\.{1,2}$/.test(value) || V2_NOT_PLAIN.test(value)) return false
  return !noId(name, value, reads)
}

function unsafeArgument({ api, name: tool, kind, args }: ZernioCall): string | undefined {
  const reads = kind === 'read'
  return Object.entries(args).find(([key, value]) => {
    if (typeof value === 'string' && /^\.{1,2}$/.test(value)) return true
    const name = plainKey(key)
    if (BODY_ARGUMENT.test(name)) return false
    const isForm = (all: typeof V2_FORMS, key: string) => {
      const forms = Object.hasOwn(all, key) ? all[key]! : {}
      return typeof value === 'string' && Object.hasOwn(forms, name) && forms[name]!.test(value)
    }
    if (api === 'v1')
      return (ID_ARGUMENT.test(name) || V2_PATH_ARGUMENT.test(name)) && !plainV1(name, value, reads) && !isForm(V1_FORMS, tool)
    const operation = zernioV2ToolName(tool)
    if (!ID_ARGUMENT.test(name) && !V2_PATH_ARGUMENT.test(name) && !(name === 'name' && operation === 'get_whats_app_library_template'))
      return false
    return !plainV2(name, value, reads) && !isForm(V2_FORMS, operation)
  })?.[0]
}

type ZernioCall = { api: 'v1' | 'v2'; name: string; kind: ZernioKind | null; args: Record<string, unknown> }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The Zernio operation a tool call runs: through a gateway, or as a tool of its own. Both servers run an operation
 * called by its own name also when they do not list it. A string says why the call cannot be read: the servers take
 * loose argument names (`tool_name` for `name`, `operationId` for `operation_id`), so a gateway call may hold only the
 * two exact ones, or the server could run another operation than the one checked here.
 */
function zernioCallOf(toolName: string, input: Record<string, unknown>): ZernioCall | string {
  const call = namedZernioCall(toolName, input)
  if (typeof call === 'string') return call
  const clash = caseClash(call.args)
  if (clash) return `The arguments have keys the server could read as one key: ${clash.slice(0, 100)}. Send each key once, in one spelling.`
  const unsafe = unsafeArgument(call)
  return unsafe === undefined
    ? call
    : `"${unsafe.slice(0, 60)}" must be a plain id or name: not empty, no path or query characters, and no plain word in place of an id. Leave out one that the call does not need. Send another one as Zernio gave it, not URL-encoded.`
}

function namedZernioCall(toolName: string, input: Record<string, unknown>): ZernioCall | string {
  const gateway =
    toolName === ZERNIO_GATEWAY
      ? ({ api: 'v1', key: 'name' } as const)
      : toolName === ZERNIO_V2_GATEWAY
        ? ({ api: 'v2', key: 'operation_id' } as const)
        : null
  if (!gateway) {
    const name = toolName.slice(ZERNIO_TOOL_PREFIX.length)
    if (!ZERNIO_NAME.test(name)) return `Not a Zernio tool name: ${JSON.stringify(name).slice(0, 80)}.`
    // The v2 server lists this one tool that is no operation and has no v1 namesake.
    if (name === 'search_operations') return { api: 'v2', name, kind: 'read', args: input }
    // A camelCase operationId is a name for the v2 gateway only, never a tool.
    const v2 = /[A-Z]/.test(name) ? undefined : ZERNIO_V2_KINDS.get(name)
    return v2 ? { api: 'v2', name, kind: v2, args: input } : { api: 'v1', name, kind: zernioV1Kind(name), args: input }
  }
  const { api, key } = gateway
  const tool = toolName.slice(ZERNIO_TOOL_PREFIX.length)
  const stray = Object.keys(input).find((k) => k !== key && k !== 'arguments')
  if (stray !== undefined)
    return `${tool} takes "${key}" and "arguments" only; move "${stray.slice(0, 60)}" into "arguments", or use the exact names.`
  const name = input[key]
  if (typeof name !== 'string' || !ZERNIO_NAME.test(name))
    return `${tool} needs "${key}": the exact ${api === 'v1' ? 'tool name' : 'operationId'}.`
  // A server may read JSON out of a string, so what is in it would go unchecked.
  const args = input.arguments ?? {}
  if (!isRecord(args)) return `Send "arguments" as a JSON object, and call ${tool} again.`
  return { api, name, kind: api === 'v1' ? zernioV1Kind(name) : (ZERNIO_V2_KINDS.get(name) ?? null), args }
}

/**
 * A write of the card list that is refused because of an argument: it raises a limit on money, deletes, or stops storage.
 * Looks at every depth, because the servers move a stray field into the body, and reads names without case, `_` and `-`.
 */
const CLEARED = (value: unknown): boolean =>
  value === null ||
  (typeof value === 'string' && /^(?:null|\[\s*\]|\{\s*\})?$/i.test(value.trim())) ||
  (Array.isArray(value) && value.length === 0)
const TRASH = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(TRASH) : typeof value === 'string' && /trash|deleted/i.test(value)
/** The folders that are surely not the trash. The id of another folder does not tell. */
const KNOWN_FOLDER = /^(?:inbox|archive|spam)$/i
const ARGUMENT_RULES: Readonly<Record<string, { why: keyof typeof REFUSED_REASON; when: (value: unknown) => boolean }>> = {
  maxdailycallspendusd: { why: 'money', when: () => true },
  maxoutboundcallsperhour: { why: 'money', when: () => true },
  maxforwardedminutesperday: { why: 'money', when: () => true },
  xcapabilities: { why: 'money', when: () => true },
  contentretention: { why: 'deletes', when: () => true },
  menu: { why: 'deletes', when: CLEARED },
  getstarted: { why: 'deletes', when: CLEARED },
  icebreakers: { why: 'deletes', when: CLEARED },
  commands: { why: 'deletes', when: CLEARED },
}
/** Rules for some writes only: the same argument is harmless in another one. */
const EMAIL_UPDATE = /update_?email_?(?:message|thread)/i
const SCOPED_RULES: readonly { write: RegExp; key: string; when: (value: unknown) => boolean }[] = [
  { write: EMAIL_UPDATE, key: 'folder', when: (value) => typeof value !== 'string' || !KNOWN_FOLDER.test(value.trim()) },
  { write: EMAIL_UPDATE, key: 'addlabels', when: TRASH },
  { write: /whats_?app_?business_?profile/i, key: 'username', when: CLEARED },
  { write: /messaging_?profile|messenger_?greeting/i, key: 'greeting', when: CLEARED },
  { write: /conversational_?automation/i, key: 'prompts', when: CLEARED },
  { write: /comment_?moderation/i, key: 'moderationstatus', when: (value) => typeof value !== 'string' || /reject/i.test(value) },
]
const plainKey = (key: string): string => key.replace(/[_-]/g, '').toLowerCase()

/** `why` is null for a text with more JSON than is looked at. A server may read JSON out of a text, so what is in it counts as if it was sent plain. */
function refusedArgument(
  name: string,
  value: unknown,
  at = '',
  depth = 0,
): { key: string; why: keyof typeof REFUSED_REASON | null } | null {
  if (depth > MAX_DEPTH) return { key: at, why: null }
  if (typeof value === 'string' && /^\s*[[{"]/.test(value)) {
    if (hasMoreValues(value, MAX_VALUES)) return { key: at, why: null }
    let inner: unknown
    try {
      inner = JSON.parse(value)
    } catch {
      // Another reader may take it (`NaN`): the names that are refused with any value.
      for (const [, key] of value.matchAll(/"([^"\\]{1,60})"\s*:/g)) {
        const rule = Object.hasOwn(ARGUMENT_RULES, plainKey(key!)) ? ARGUMENT_RULES[plainKey(key!)] : undefined
        if (rule?.when(undefined)) return { key: key!, why: rule.why }
      }
      return null
    }
    return refusedArgument(name, inner, at, depth + 1)
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = refusedArgument(name, item, at, depth + 1)
      if (found) return found
    }
    return null
  }
  if (!isRecord(value)) return null
  for (const [key, inner] of Object.entries(value)) {
    const plain = plainKey(key)
    const rule = Object.hasOwn(ARGUMENT_RULES, plain) ? ARGUMENT_RULES[plain] : undefined
    if (rule?.when(inner)) return { key, why: rule.why }
    if (SCOPED_RULES.some((scoped) => scoped.key === plain && scoped.write.test(name) && scoped.when(inner))) return { key, why: 'deletes' }
    const found = refusedArgument(name, inner, key, depth + 1)
    if (found) return found
  }
  return null
}

/** Reads that publish a page, or replace a public link, when this argument is set: then staff allow them like a write. */
const ACTING_READS: ReadonlyMap<string, string> = new Map([
  ['createConversionAudit', 'public'],
  ['create_conversion_audit', 'public'],
  ['conversion_audit_audit_conversion_tracking', 'public'],
  ['getWhatsAppFlowPreview', 'invalidate'],
  ['get_whats_app_flow_preview', 'invalidate'],
  ['whatsapp_flows_get_whats_app_flow_preview', 'invalidate'],
])
const sets = (value: unknown, argument: string): boolean =>
  Array.isArray(value)
    ? value.some((item) => sets(item, argument))
    : isRecord(value) &&
      Object.entries(value).some(([key, inner]) =>
        plainKey(key) === argument ? inner !== false && inner !== 'false' : sets(inner, argument),
      )
/** A `body` sent as a text that holds JSON, under any spelling of the name. A note such as `[Call] back` or `{{name}}, hello` is plain text. */
const hasJsonBody = (args: Record<string, unknown>): boolean =>
  Object.entries(args).some(
    ([key, value]) => plainKey(key) === 'body' && typeof value === 'string' && /^\s*(?:\{\s*["}]|\[\s*[[{"])/.test(value),
  )

/**
 * Madison never changes an ad account directly and never approves a change. Through the Zernio MCP server, v1 or v2,
 * gateway or direct tool, she may read, stage any ads write that takes `stage` (the flag must be in the call), and
 * discard or stage again a staged change, but not edit one (ZERNIO_CHANGE_EDIT). Confirming is for staff, in the chat's sidebar. A write outside ads
 * needs a staff member's Allow on that call (`ask`), and one that moves money, deletes, connects or gives access is refused. All
 * else is refused: an ads write that cannot be staged, and a tool or operation the lists do not know. Denying a call
 * that lacks `stage: true`, instead of adding the flag, keeps the rule true whether or not the CLI applies a hook's
 * rewritten input.
 */
export function zernioDecision(toolName: string, input: Record<string, unknown>): ZernioDecision {
  const call = zernioCallOf(toolName, input)
  if (typeof call === 'string') return deny(call)
  const { api, name, args } = call
  const acting = ACTING_READS.get(name)
  const kind = acting && (hasJsonBody(args) || sets(args, acting)) ? 'ask' : call.kind
  if (kind === 'read' || kind === 'upkeep') return ALLOW
  if (kind === 'confirm')
    return deny(
      'You cannot confirm a staged ad change. Only staff approve or reject it, in the Ads tab of the chat sidebar. Tell the staff member what you staged and why.',
    )
  if (kind === 'edit')
    return deny(
      `A staged change is not edited: staff may be looking at it now. Discard it with ${api === 'v1' ? 'ad_changes_discard_ad_change' : 'deleteAdChange'}, then stage the write again with the new values.`,
    )
  const shown = name.slice(0, 80)
  if (kind === 'ask') {
    // A server may read JSON out of a string, so what is in it would go unchecked, and staff could not read it on the card.
    if (hasJsonBody(args)) return deny(`Send "body" as a JSON object, not as a string, and call ${shown} again.`)
    const argument = refusedArgument(name, args)
    if (argument && argument.why === null)
      return deny(`Send "${argument.key.slice(0, 60)}" as JSON values, not as a text, and with fewer of them, and call ${shown} again.`)
    if (argument?.why)
      return deny(
        `${shown} with "${argument.key.slice(0, 60)}" is not available to you: ${REFUSED_REASON[argument.why]}. Leave it out, or tell the staff member exactly what you would do, and they do it by hand in Zernio.`,
      )
  }
  if (kind === 'ask')
    return { behavior: 'ask', message: `Madison wants to run ${shown} in Zernio: staff approve each change outside the ad account.` }
  const refused = kind && REFUSED_REASON[kind]
  if (refused)
    return deny(
      `${shown} is not available to you: ${refused}. Tell the staff member exactly what you would do, and they do it by hand in Zernio.`,
    )
  if (kind === null) {
    if (ZERNIO_ADS_TOOL.test(name))
      return deny(
        `${shown} cannot be staged, so it is not available to you. Describe the exact change for the staff member, who makes it by hand.`,
      )
    return deny(
      `${shown} is not available to you: it is an ads write that cannot be staged, or the service does not know it. Check the exact name with ${api === 'v1' ? 'search_tools' : 'search_operations'}. If the name is right, tell the staff member what you wanted to do, and they do it by hand in Zernio.`,
    )
  }
  // `stage` goes next to the other arguments. v1 declares a boolean, v2 the text "true" (a query field). The v2 MCP server
  // sends nothing for a boolean, so both are safe here, and the refusals below ask for the form each server takes. A v2 body has no such field: the server refuses it there, so it is refused here with the reason.
  const places = api === 'v2' ? [args, args.body] : [args]
  const flag = api === 'v2' ? '"stage": "true"' : '"stage": true'
  if (api === 'v2' && typeof args.body === 'string')
    return deny(`Send "body" as a JSON object, not as a string, and call ${shown} again with ${flag} in its arguments.`)
  if (api === 'v2' && isRecord(args.body) && args.body.stage !== undefined)
    return deny(`Take "stage" out of "body": call ${shown} again with ${flag} next to "body" in its arguments.`)
  if (args.stage !== true && !(api === 'v2' && args.stage === 'true')) {
    return deny(
      `Every ad change is staged: call ${shown} again with ${flag} in its arguments. Nothing is written to the ad network; staff approve or reject the change in the chat sidebar.`,
    )
  }
  const dryRun = DRY_RUN_ARGUMENTS.find((name) => places.some((place) => isRecord(place) && place[name] !== undefined))
  if (dryRun) return deny(`Remove "${dryRun}": a staged change is already checked and writes nothing.`)
  return ALLOW
}

/** True for a call whose answer may name a newly staged change (ad-changes.ts): a write that can be staged, or a failed change staged again. */
export function isZernioStagingCall(toolName: string, input: unknown): boolean {
  if (!toolName.startsWith(ZERNIO_TOOL_PREFIX) || !isRecord(input)) return false
  // By its name only: the log of a chat can hold a call from before a rule of today.
  const call = namedZernioCall(toolName, input)
  return typeof call !== 'string' && (call.kind === 'stageable' || ZERNIO_RESTAGE.has(call.name))
}

/** Whether a Zernio call only reads: what a chat in plan mode may run. A call that cannot be read is no read. */
export function isZernioRead(toolName: string, input: Record<string, unknown>): boolean {
  const call = zernioCallOf(toolName, input)
  return typeof call !== 'string' && call.kind === 'read'
}

/** Reads that open the address, or contact the mail server, in these arguments; Zernio adds `https://` to a bare name. By a part of the name: both APIs, and a tool that a list does not know yet. */
const OPENING_READS: readonly { read: RegExp; keys: RegExp }[] = [
  { read: /conversion_?audit/i, keys: /url$|^host$/ },
  { read: /keyword_?ideas/i, keys: /url$/ },
  { read: /discover_?imap/i, keys: /^(?:email|emailaddress|mail|username|user|domain|host)$/ },
]
/**
 * An argument that holds an address in any call: there a bare name (`example.com/a.png`) counts as one too, but not behind a whole
 * address, and not under another name (`images`, `website`): Zernio opens only whole addresses there.
 */
const ADDRESS_KEY = /(?:url|uri|link|href|src)s?$/
const BARE_ADDRESS = /^(?:[\\/]{2,})?[^\s\\/?#.。．｡()[\]{}\"]+[.。．｡][^\s]/
/** Texts that Zernio hands to an ad network or a search as they are: an address in one is a word to look for. */
const SEARCH_WORDS = /^(?:search|keywords?|seedkeywords?)$/
const SEARCH_QUERY = /^(?:query|gaql|q)$/
const WHOLE_ADDRESS = /https?:[^\s"'<>]+/gi
/** One more address behind a sign that parts a list. */
const NEXT_ADDRESS = /(?<=[,;|()])(?=(https?:[^\s"'<>]{1,2048}))/gi
/** More addresses than a call needs. The rest is not read, so the call counts as one that cannot be read. */
const MAX_ADDRESSES = 1000
/** What a refusal names when the host cannot be read. */
const NO_HOST = 'an address that Madison cannot read'
/** No read of Zernio has arguments this deep. */
const MAX_DEPTH = 50
/** More values than a call needs, those in the JSON of its texts too. The rest is not looked at, and such a text is not parsed: it would take the memory that all calls share. */
const MAX_VALUES = 100_000
/** The signs of all texts of one call that are parsed: a text in a text in a text has few values, and each level is a whole copy. */
const MAX_PARSED = 10_000_000
/** The addresses of one call. A long list of keywords has one or two for each. */
const MAX_CALL_ADDRESSES = 20_000
/** No address has this much before its path, or this many slashes before its host. A part of one, cut before its host ends, would show another host. */
const LONG_HOST = /^(?:[\\/]{1000}|[\\/]*[^\\/?#]{1000})/

/** What was found in a call, and how much of it may still be read. */
type Look = { found: Set<string>; values: number; parsed: number; addresses: number }

/** Whether the JSON in `text` can have more than `most` values. Builds nothing; a sign inside a text counts too. */
function hasMoreValues(text: string, most: number): boolean {
  let values = 1
  for (let i = 0; i < text.length && values <= most; i++) {
    const char = text[i]
    if (char === ',' || char === '[' || char === '{') values++
  }
  return values > most
}

/** The host of an address with or without its scheme, read as Zernio reads it: only http and https are a scheme, and anything else gets `https://` in front. */
function hostIn(address: string): string {
  const text = address.trim().replace(/^sc-domain:/i, '')
  if (LONG_HOST.test(text.replace(/^https?:/i, ''))) return NO_HOST
  try {
    return new URL(/^https?:[\\/]/i.test(text) ? text : `https://${text.replace(/^[\\/]+/, '')}`).hostname || NO_HOST
  } catch {
    return NO_HOST
  }
}

/** Adds the hosts in `value`: of whole addresses, and of any form of address where `keys` says that the read opens it. What cannot be read counts as a host that no list has. */
function findHosts(value: unknown, key: string, keys: RegExp | undefined, look: Look, depth = 0): void {
  const { found } = look
  const add = (address: string) => void found.add(look.addresses-- > 0 ? hostIn(address) : NO_HOST)
  if (depth > MAX_DEPTH || look.values-- <= 0 || found.size > MAX_ADDRESSES) {
    found.add(NO_HOST)
  } else if (Array.isArray(value)) {
    for (const item of value) findHosts(item, key, keys, look, depth + 1)
  } else if (isRecord(value)) {
    for (const [name, inner] of Object.entries(value)) findHosts(inner, plainKey(name), keys, look, depth + 1)
  } else if (typeof value === 'string' && value.trim() !== '') {
    // A server may read JSON out of a text, so what is in it counts as if it was sent plain.
    const json = /^\s*[[{"]/.test(value)
    if (json && (value.length > look.parsed || hasMoreValues(value, look.values))) {
      found.add(NO_HOST)
    } else if (json) {
      look.parsed -= value.length
      let inner: unknown
      try {
        inner = JSON.parse(value)
      } catch {
        // Another reader may take it (`NaN`). A keyword such as [shoes] or "shoes" men is a plain text.
        if (/^\s*(?:\{|\[[^\]]*[{"])/.test(value) && !SEARCH_WORDS.test(key) && (keys || /\\u/i.test(value))) found.add(NO_HOST)
      }
      findHosts(inner, key, keys, look, depth + 1)
    }
    if (SEARCH_WORDS.test(key)) return
    // A mail address: its server stands after the last "@".
    if (keys?.test(key)) add(/mail|user/.test(key) ? value.slice(value.lastIndexOf('@') + 1) : value)
    // A whole address may have a space or a comma in its path. Another one behind it is found below.
    else if (ADDRESS_KEY.test(key) && !/^\s*https?:/i.test(value)) {
      const parts = value.split(/[\s,;|]+/, MAX_ADDRESSES + 1)
      if (parts.length > MAX_ADDRESSES) found.add(NO_HOST)
      for (const part of parts) if (BARE_ADDRESS.test(part)) add(part)
    }
    if (!keys && SEARCH_QUERY.test(key)) return
    // The whole text first: a URL parser drops the line breaks and tabs inside an address.
    if (/^[\x00-\x20]*https?:/i.test(value.replace(/[\t\n\r]/g, '').trim())) add(value)
    let left = MAX_ADDRESSES
    for (const signs of [WHOLE_ADDRESS, NEXT_ADDRESS])
      for (const match of value.matchAll(signs)) {
        if (left-- <= 0 || look.addresses <= 0) return void found.add(NO_HOST)
        const address = match[1] ?? match[0]
        add(address)
        // Cut before its path: a space or a quote can stand before the "@" of an address, and the host comes after it. Not in a text
        // with words before the address, which nothing opens as one.
        const isOne = keys?.test(key) || ADDRESS_KEY.test(key) || value.slice(0, match.index).trim() === ''
        if (isOne && /^https?:[\\/]*[^\\/?#]*$/i.test(address)) {
          const end = match.index + address.length
          const rest = /^[^\\/?#,;|]*/.exec(value.slice(end, end + 2048))![0]
          if (rest.includes('@')) add(address + rest)
        }
      }
  }
}

/**
 * The hosts of the web addresses in a Zernio call that runs with no Allow: a read, or an ad change that is staged. Zernio opens some of
 * them, with all that stands in the address (the pictures of a new Google campaign already when it is staged), so in a scheduled run each
 * host must be a site of the routine, as for web_fetch (routine-sites.ts), and a job sends none. It looks at every such call: no list says
 * for sure which ones open an address. A write that needs an Allow is refused there anyway.
 */
export function zernioCallHosts(toolName: string, input: Record<string, unknown>): string[] {
  const call = zernioCallOf(toolName, input)
  if (typeof call === 'string' || (call.kind !== 'read' && call.kind !== 'stageable' && call.kind !== 'upkeep')) return []
  const found = new Set<string>()
  findHosts(call.args, '', OPENING_READS.find(({ read }) => read.test(call.name))?.keys, {
    found,
    values: MAX_VALUES,
    parsed: MAX_PARSED,
    addresses: MAX_CALL_ADDRESSES,
  })
  return [...found]
}

/** What the model reads when `why` (a site that the routine does not name) stops a Zernio call. */
export const zernioSiteRefusal = (why: string): string => `This Zernio call did not run: it changed and staged nothing. ${why}`

/** Whether `name` is one of the ads reads that a job may run: of the v2 API, or of either. */
export const isZernioV2JobRead = (name: string): boolean => ZERNIO_V2_JOB_NAMES.has(name)
export const isZernioJobRead = (name: string): boolean => (ZERNIO_NAME.test(name) && ZERNIO_READ_TOOL.test(name)) || isZernioV2JobRead(name)

/** A job may run only the ads reads of ZERNIO_READ_TOOL and their v2 equals, through either gateway or as a direct tool. */
export function zernioJobDecision(toolName: string, input: Record<string, unknown>): ToolDecision {
  const call = zernioCallOf(toolName, input)
  if (typeof call === 'string') return deny(call)
  if (call.kind === 'read' && (call.api === 'v1' ? ZERNIO_READ_TOOL.test(call.name) : ZERNIO_V2_JOB_NAMES.has(call.name))) {
    if (zernioCallHosts(toolName, input).length === 0) return ALLOW
    return deny(
      `A job sends no web address to Zernio: call ${call.name.slice(0, 80)} again without it (keyword ideas take "seedKeywords").`,
    )
  }
  return deny(
    `Jobs are read-only: ${call.name.slice(0, 80)} is not one of the ads reads jobs may run (campaigns, insights, accounts, conversions).`,
  )
}
