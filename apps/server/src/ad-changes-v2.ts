// A staged change of Zernio's API v2 (`GET /v2/ads/changes/{id}`), as the change the web app reads: the shape of v1,
// with the ad network's own ids. The web app places a change in the account tree by those ids, and it deploys apart from
// this service, so the shape stays the same on both versions.

import { createHash } from 'node:crypto'
import { errorForLog, relayedReason, relayedWords } from '@madison/errors'

type Json = Record<string, unknown>
export type DiffEntry = { field: string; before: unknown; after: unknown; beforeAvailable: boolean; added?: unknown[]; removed?: unknown[] }

/** The v2 reads that give an object's platform ids, by its Zernio id. */
type ObjectPath = 'campaigns' | 'ad-sets' | 'ads' | 'ad-accounts'
/** `campaignId`: the campaign that the object is or sits in, null for an ad account. */
export type PlatformIds = { id: string | null; adAccountId: string | null; campaignId: string | null }
/** Null when Zernio does not give them: the change then keeps Zernio's id. */
export type ReadPlatformIds = (path: ObjectPath, zernioId: string) => Promise<PlatformIds | null>
/** The bid strategy a Google campaign uses (`getCampaignBidding`), null when Zernio does not give it. */
export type ReadBidding = (campaignId: string) => Promise<Json | null>

export const PLATFORM_ID_FIELD: Record<ObjectPath, string> = {
  campaigns: 'platformCampaignId',
  'ad-sets': 'platformAdSetId',
  ads: 'platformAdId',
  'ad-accounts': 'platformAdAccountId',
}

const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const isZernioId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{24}$/.test(v)

/** The writes the web app places at a level of the ad account; `status` is the type when the write sets nothing else. */
const TYPED: Record<string, { type: string; status?: string }> = {
  updateCampaign: { type: 'campaign_update', status: 'campaign_status' },
  updateAdSet: { type: 'ad_set_update', status: 'ad_set_status' },
  updateAd: { type: 'ad_update', status: 'ad_status' },
  updateCampaignTargeting: { type: 'campaign_targeting' },
  createAdAccountCampaign: { type: 'campaign_create' },
  createAdSet: { type: 'ad_set_create' },
  createAdAccountAd: { type: 'ad_create' },
}
/** Where an object's platform ids are read, by the type of the change's target. */
const PATH_OF_TARGET: Record<string, ObjectPath> = { campaign: 'campaigns', ad_set: 'ad-sets', ad: 'ads' }

/** The v1 names the web app knows deletes, keyword writes and writes of ad copy by; any other write keeps its v2 name. */
const V1_OPERATION: Record<string, string> = {
  deleteCampaign: 'deleteAdCampaign',
  createAdAccountKeywords: 'addAdKeywords',
  updateKeyword: 'updateAdKeyword',
  deleteKeyword: 'removeAdKeyword',
  createAdAccountCreative: 'createAdCreative',
  updateCreative: 'updateAdCreative',
  createAssetGroup: 'createGoogleAssetGroup',
  updateAssetGroup: 'updateGoogleAssetGroup',
  createAdAccountMessagingAd: 'createMessagingAd',
  createAdAccountNegativeKeywordList: 'createAdNegativeKeywordList',
}
/** One v2 write for two of v1: `keywords` replaces the list, `add` and `remove` edit it. */
const LIST_OPERATION: Record<string, { replace: string; edit: string }> = {
  updateCampaignNegativeKeywords: { replace: 'replaceCampaignNegativeKeywords', edit: 'editCampaignNegativeKeywords' },
  updateAdAccountNegativeKeywordListKeywords: {
    replace: 'replaceAdNegativeKeywordListKeywords',
    edit: 'editAdNegativeKeywordListKeywords',
  },
}

function operationName(operation: string, body: Json): string {
  const list = LIST_OPERATION[operation]
  if (list) return body.keywords === undefined ? list.edit : list.replace
  return V1_OPERATION[operation] ?? operation
}

function leavesOf(path: string, value: unknown): DiffEntry[] {
  if (isRecord(value) && Object.keys(value).length > 0)
    return Object.entries(value).flatMap(([key, inner]) => leavesOf(`${path}.${key}`, inner))
  return [{ field: path, before: null, after: value, beforeAvailable: false }]
}

const entriesOf = (values: Json): DiffEntry[] =>
  Object.entries(values).flatMap(([key, value]) => (value === undefined ? [] : leavesOf(key, value)))

/** The same text for the same values, whatever the order of the keys. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, inner: unknown) =>
    isRecord(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : inner,
  ) ?? 'null'

/** A Google campaign edit with one of these replaces the whole bid strategy, its target included. */
const GOOGLE_STRATEGY_FIELDS = ['bidStrategy', 'portfolioBidStrategyId', 'targetImpressionShare', 'manualCpc']
const GOOGLE_BID_FIELDS = [...GOOGLE_STRATEGY_FIELDS, 'bidAmount', 'roasAverageFloor']
const STRATEGY_IN_USE = 'strategy in use'
/** The bid values that Zernio reads from Google when it stages a change, and again when it confirms one. */
const READ_BID_FIELDS = ['bidStrategy', 'bidAmount', 'roasAverageFloor']

const replacesGoogleStrategy = (change: Json, body: Json) =>
  change.operation === 'updateCampaign' && change.platform === 'google' && GOOGLE_STRATEGY_FIELDS.some((field) => body[field] !== undefined)

/**
 * The bid lines of a write that replaces a Google strategy: what it sends, and what it removes because the request leaves
 * it out (a target ROAS, a portfolio). `bidding` is Zernio's copy of the strategy on Google, synced every day
 * (`getCampaignBidding`). `read` is what the change starts from (`preview.before`): Google's values as Zernio read them, which its confirm
 * checks; when Google did not answer, the last ones written through Zernio. So `read` wins where it names a strategy, also when the copy was
 * not read: the lines are then the same as with a copy that agrees. When the two are different, a line says so.
 */
function bidLines(body: Json, bidding: Json | null, read: Json): DiffEntry[] {
  const copy = bidding && isRecord(bidding.bidSpec) ? bidding.bidSpec : null
  const named = typeof read.bidStrategy === 'string'
  const differ =
    bidding !== null && read.bidStrategy !== undefined && READ_BID_FIELDS.some((field) => (read[field] ?? null) !== (copy?.[field] ?? null))
  const inUse = named && (differ || !bidding) ? Object.fromEntries(READ_BID_FIELDS.map((field) => [field, read[field] ?? null])) : copy
  const sent = entriesOf(Object.fromEntries(GOOGLE_BID_FIELDS.map((field) => [field, body[field]])))
  if (!bidding && !named)
    return [
      ...sent,
      {
        field: STRATEGY_IN_USE,
        before: null,
        after: 'The bid strategy in use was not read. This change replaces it, and its target. Check it in Google Ads before you confirm.',
        beforeAvailable: false,
      },
    ]
  // Zernio maps no values for manual CPC, an impression share target and some newer strategies: only their type is known.
  if (!inUse)
    return [
      ...sent,
      {
        field: STRATEGY_IN_USE,
        before: bidding?.biddingStrategyType ?? null,
        after: 'Replaced by this change, with its target',
        beforeAvailable: true,
      },
    ]
  const compared = sent.map((line) =>
    line.after === inUse[line.field] || isRecord(body[line.field.split('.')[0]!])
      ? line
      : { ...line, before: inUse[line.field] ?? null, beforeAvailable: true },
  )
  const removed = GOOGLE_BID_FIELDS.filter((field) => body[field] === undefined && inUse[field] !== undefined && inUse[field] !== null)
  const uncertain: DiffEntry = {
    field: STRATEGY_IN_USE,
    before: null,
    after: 'The bid strategy in use is not certain: Zernio has two different values for it. Check it in Google Ads before you confirm.',
    beforeAvailable: false,
  }
  return [
    ...compared,
    ...removed.map((field) => ({ field, before: inUse[field], after: null, beforeAvailable: true })),
    ...(differ ? [uncertain] : []),
  ]
}

type RequestPart = 'path' | 'body' | 'query'
/** What steers the request: the change is staged whatever they say. */
const QUERY_FLAGS = new Set(['stage', 'validateOnly'])

/** The target lists that Zernio's preview has by the label of each entry, with the list of its `targetingIds` that has the id of each label. */
const LABELLED: Record<string, 'locations' | 'languages'> = {
  'targeting.locations': 'locations',
  'targeting.excludedLocations': 'locations',
  'targeting.countries': 'locations',
  'targeting.regions': 'locations',
  'targeting.cities': 'locations',
  'targeting.zips': 'locations',
  'targeting.metros': 'locations',
  'targeting.languages': 'languages',
}

/** Whether Zernio's line has this value as it was sent, or in the form that Zernio gives it: a text, `{ id }`, 1 for true, the id of an URN. */
function isValue(shown: unknown, sent: unknown): boolean {
  if (canonical(shown) === canonical(sent)) return true
  if (sent === null || typeof sent === 'object' || sent === '') return false
  if (typeof sent === 'boolean') return shown === Number(sent)
  const named = isRecord(shown) ? (shown.id ?? shown.key) : shown
  if (typeof named !== 'string' && typeof named !== 'number') return false
  return String(named) === String(sent) || (/^urn:/.test(String(sent)) && String(sent).endsWith(`:${named}`))
}

/** `isValue` against any one of `held`, with one look at each: a list can have thousands of entries. */
function holds(held: unknown[]): (sent: unknown) => boolean {
  const exact = new Set(held.map(canonical))
  const names = new Set<string>()
  for (const one of held) {
    const named = isRecord(one) ? (one.id ?? one.key) : one
    if (typeof named === 'string' || typeof named === 'number') names.add(String(named))
  }
  return (sent) => {
    if (exact.has(canonical(sent))) return true
    if (sent === null || typeof sent === 'object' || sent === '') return false
    if (typeof sent === 'boolean') return exact.has(String(Number(sent)))
    const text = String(sent)
    if (names.has(text)) return true
    // The last parts of an URN: `urn:li:campaign:1` is `1` and `campaign:1`.
    if (/^urn:/.test(text))
      for (let at = text.indexOf(':'); at >= 0; at = text.indexOf(':', at + 1)) if (names.has(text.slice(at + 1))) return true
    return false
  }
}

/**
 * What Zernio's lines do not show of a value of the request; null when they show all of it. Zernio's line has what the write leaves, so a
 * list there can have another order, be longer (a link adds to what is linked) or name the value as removed (an unlink). A null empties the
 * value, and Zernio's line says to what.
 */
function notShown(zernios: DiffEntry[], sent: DiffEntry, targetingIds: Json): DiffEntry | null {
  const lines = zernios.filter(({ field }) => field === sent.field)
  if (lines.length === 0) return sent
  if (sent.after === null || lines.some(({ after }) => isValue(after, sent.after))) return null
  if (!Array.isArray(sent.after) || sent.after.length === 0) return sent
  const held = lines.flatMap(({ after, removed }) => (Array.isArray(after) ? [...after, ...(removed ?? [])] : []))
  const isHeld = holds(held)
  const list = LABELLED[sent.field]
  const ids = list && isRecord(targetingIds[list]) ? targetingIds[list] : {}
  const labels = list ? held.filter((one) => typeof one === 'string') : []
  const names = new Set(labels.map((label) => label.toLowerCase()))
  const labelIds = new Set(labels.map((label) => ids[label]))
  const isLabelled = (value: unknown) => typeof value === 'string' && (names.has(value.toLowerCase()) || labelIds.has(value))
  const left = sent.after.filter((value) => !isHeld(value) && !isLabelled(value))
  return left.length > 0 ? { ...sent, after: left } : null
}

/**
 * The lines of a value of the body. Zernio's preview has the list of a bulk change as one value per object, under its platform and id
 * (`campaigns.google:111.status`), which names each one. An object that the preview does not have stays in the list, as it was sent.
 */
function bodyLines(key: string, value: unknown, preview: Json): DiffEntry[] {
  const objects = preview[key]
  if (!Array.isArray(value) || !isRecord(objects)) return leavesOf(key, value)
  const lines: DiffEntry[] = []
  const others: unknown[] = []
  for (const item of value) {
    const { platform, platformCampaignId, ...rest } = isRecord(item) ? item : ({} as Json)
    const name = `${String(platform)}:${String(platformCampaignId)}`
    if (typeof platform !== 'string' || typeof platformCampaignId !== 'string' || !Object.hasOwn(objects, name)) others.push(item)
    else
      lines.push(
        ...leavesOf(`${key}.${name}`, objects[name]),
        ...Object.entries(rest).flatMap(([field, inner]) => leavesOf(`${key}.${name}.${field}`, inner)),
      )
  }
  return others.length > 0 || value.length === 0 ? [...lines, { field: key, before: null, after: others, beforeAvailable: false }] : lines
}

/**
 * Every value the write sends. Zernio's own diff leaves out two kinds of value, and the write sends both:
 * - a field Zernio does not read before staging (nine of a campaign's fifteen, all of a create's);
 * - a value its stored copy already holds. That copy is the last sync, not the ad network now: after an edit made on the
 *   network, the write can change a value that Zernio calls unchanged.
 * They are added from the stored request with no "before", so staff never publish a value they did not see. A line of Zernio's stands for a
 * value of the request only when it has that value. The path and the query are values too, as on v1, so a delete names its object. Left out
 * are the values that the change shows apart: its target at a level of the account, its ad account and its account.
 * `bids` are the bid lines of a write that replaces a Google strategy, in place of Zernio's.
 */
function diffOf({ change, body, typed, bids }: { change: Json; body: Json; typed: boolean; bids: DiffEntry[] | null }): DiffEntry[] {
  const zernios = Array.isArray(change.diff) ? (change.diff as DiffEntry[]) : []
  const shown = bids ? [...zernios.filter(({ field }) => !GOOGLE_BID_FIELDS.includes(field.split('.')[0]!)), ...bids] : zernios
  const { before, after } = isRecord(change.preview) ? change.preview : ({} as Json)
  const preview = isRecord(after) ? after : {}
  const targetingIds = isRecord(before) && isRecord(before.targetingIds) ? before.targetingIds : {}
  const input = isRecord(change.input) ? change.input : {}
  const target = isRecord(change.target) ? change.target : {}
  const isApart = (part: RequestPart, key: string, value: unknown) =>
    (part === 'query' && QUERY_FLAGS.has(key)) ||
    (part === 'path' && typed && value === target.id) ||
    ((key === 'adAccountId' || key === 'accountId') && value === change[key])
  const sent = (part: RequestPart, values: unknown, lines: (key: string, value: unknown) => DiffEntry[]) =>
    Object.entries(isRecord(values) ? values : {})
      .filter(([key, value]) => value !== undefined && !isApart(part, key, value))
      .flatMap(([key, value]) => lines(key, value).map((line) => ({ part, line })))
  const all = [
    ...sent('body', body, (key, value) => bodyLines(key, value, preview)),
    // The operations of today take an object. Anything else is one value.
    ...(input.body === undefined || input.body === null || isRecord(input.body) ? [] : sent('body', { body: input.body }, leavesOf)),
    ...sent('query', input.query, leavesOf),
    ...sent('path', input.params, leavesOf),
  ]
  // The web app reads the values of the path by their plain name, so a value of the same name elsewhere gets the longer one.
  const inPath = new Map(all.filter(({ part }) => part === 'path').map(({ line }) => [line.field, line]))
  const lines = [...shown]
  // A line can also have a whole object: it shows each value in it.
  const zernioShows = shown.flatMap((line) => [line, ...(isRecord(line.after) ? leavesOf(line.field, line.after) : [])])
  const isSame = (one: DiffEntry | undefined, line: DiffEntry) =>
    one !== undefined && one.field === line.field && canonical(one.after) === canonical(line.after)
  for (const { part, line } of all) {
    const left = notShown(zernioShows, line, targetingIds)
    const other = part === 'path' ? undefined : inPath.get(line.field)
    if (!left || isSame(other, line) || lines.some((one) => isSame(one, line))) continue
    const isTaken = other !== undefined || lines.some(({ field }) => field === line.field)
    lines.push(isTaken ? { ...left, field: `${part}.${line.field}` } : left)
  }
  return lines
}

/**
 * The lines of a change of v1, whose answer has the request next to Zernio's own lines: `body` for a typed change, and also
 * `request.params` and `request.query` for a write that is staged as its request.
 */
export function v1DiffOf(change: Json): DiffEntry[] {
  const { params, query } = isRecord(change.request) ? change.request : ({} as Json)
  // What says how to stage and where, not what changes.
  const isControl = (key: string, value: unknown) => QUERY_FLAGS.has(key) || (key === 'platform' && value === change.platform)
  const body = Object.entries(isRecord(change.body) ? change.body : {}).filter(([key, value]) => !isControl(key, value))
  return diffOf({
    change: { ...change, input: { params, query }, target: { id: change.targetId } },
    body: Object.fromEntries(body),
    typed: change.type !== 'operation',
    bids: null,
  })
}

/**
 * Names what a person saw of a change. A confirm sends it back, and is refused when the change has another one now. It has the lines that the
 * page shows and all that they come from: Zernio's own values, the request, and the object and account it goes to.
 */
export const versionOf = (shown: unknown): string => createHash('sha256').update(canonical(shown)).digest('hex')

/** The values that name an object of the account, shown by the network's id. */
const ID_FIELDS: Record<string, ObjectPath> = { campaignId: 'campaigns', existingCampaignId: 'campaigns', adSetId: 'ad-sets', adId: 'ads' }

/**
 * The campaigns that a change acts on or in, by the ad network's ids: of its target, of the parents that its request names, and each one of a
 * bulk change. None for a new campaign; null when one of them could not be read.
 */
export async function campaignsOfChange(change: Json, readIds: ReadPlatformIds): Promise<string[] | null> {
  const input = isRecord(change.input) ? change.input : {}
  const [body, params, query] = [input.body, input.params, input.query].map((part) => (isRecord(part) ? part : {})) as [Json, Json, Json]
  const target = isRecord(change.target) ? change.target : {}
  const objects = new Map<string, ObjectPath>()
  const targetPath = PATH_OF_TARGET[String(target.type)]
  if (targetPath && isZernioId(target.id)) objects.set(target.id, targetPath)
  for (const [field, path] of Object.entries(ID_FIELDS))
    for (const id of [body[field], params[field], query[field]]) if (isZernioId(id)) objects.set(id, path)
  // A create in an existing campaign can name it by the network's id.
  const byNetworkId = [body.campaignId, body.existingCampaignId].filter((id) => !isZernioId(id))
  const read = await Promise.all([...objects].map(([id, path]) => readIds(path, id)))
  if (read.includes(null)) return null
  const several = Array.isArray(body.campaigns) ? body.campaigns.map((one) => (isRecord(one) ? one.platformCampaignId : null)) : []
  return [
    ...new Set(
      [...read.map((object) => object?.campaignId), ...several, ...byNetworkId].filter(
        (id): id is string => typeof id === 'string' && id !== '',
      ),
    ),
  ]
}

/** The change in the v1 shape. Only `staged` changes get here. */
export async function wireChangeOf(
  change: Json,
  { readIds, readBidding }: { readIds: ReadPlatformIds; readBidding: ReadBidding },
): Promise<Json> {
  const operation = String(change.operation)
  const input = isRecord(change.input) ? change.input : {}
  const body = isRecord(input.body) ? input.body : {}
  const target = isRecord(change.target) ? change.target : {}
  const typed = TYPED[operation]
  const path = PATH_OF_TARGET[String(target.type)]
  const object = path && isZernioId(target.id) ? await readIds(path, target.id) : null
  const account = object?.adAccountId ?? (isZernioId(change.adAccountId) ? (await readIds('ad-accounts', change.adAccountId))?.id : null)
  const onlyStatus = Object.keys(body).length === 1 && body.status !== undefined
  const campaignId = isRecord(input.params) ? input.params.campaignId : null
  const replaces = replacesGoogleStrategy(change, body)
  const bidding = replaces && typeof campaignId === 'string' ? await readBidding(campaignId) : null
  const bids = replaces
    ? bidLines(body, bidding, isRecord(change.preview) && isRecord(change.preview.before) ? change.preview.before : {})
    : null
  const lines = diffOf({ change, body, typed: typed !== undefined, bids })
  const named = await Promise.all(
    lines.map(async (entry) => {
      const kind = ID_FIELDS[entry.field]
      if (!kind || !isZernioId(entry.after)) return entry
      return { ...entry, after: (await readIds(kind, entry.after))?.id ?? entry.after }
    }),
  )
  // The path of an edit can name its target by an older id of Zernio's: on the network it is the same object, which the change shows apart.
  const diff = named.filter(
    ({ field, after }, at) =>
      !(
        typed &&
        object?.id &&
        ID_FIELDS[field] === path &&
        after === object.id &&
        after !== lines[at]!.after &&
        isRecord(input.params) &&
        input.params[field] === lines[at]!.after
      ),
  )
  const params = isRecord(input.params) ? Object.keys(input.params) : []
  return {
    id: change.id,
    type: typed ? (onlyStatus && typed.status) || typed.type : 'operation',
    // The path names the path values only: the web app reads them there, to tell them from the values the write changes.
    ...(typed
      ? {}
      : {
          request: {
            operation: operationName(operation, body),
            method: /^(?:delete|remove|unlink)/.test(operation) ? 'DELETE' : 'POST',
            path: params.map((name) => `{${name}}`).join('/'),
          },
        }),
    platform: change.platform,
    accountId: change.accountId ?? null,
    adAccountId: account ?? (typeof change.adAccountId === 'string' ? change.adAccountId : 'unknown'),
    // The same one for every change of an ad account, also when the network's id could not be read.
    ...(typeof change.adAccountId === 'string' ? { zernioAdAccountId: change.adAccountId } : {}),
    targetId: object?.id ?? (typeof target.id === 'string' ? target.id : null),
    targetName: typeof target.name === 'string' ? target.name : null,
    status: change.status,
    // When Zernio drops the change unless someone decides; the panel says so once it has passed.
    expiresAt: typeof change.expiresAt === 'string' ? change.expiresAt : null,
    creates: change.creates === true,
    createdBy: change.createdBy,
    createdAt: change.createdAt,
    campaignIds: (await campaignsOfChange(change, readIds)) ?? [],
    diff,
    // Another version can then come from this read, and not from a change of the values.
    ...(replaces && !bidding ? { biddingUnread: true } : {}),
    // Of the lines as Zernio names their objects: a read of a network's id that fails one time is no other change.
    version: versionOf([
      lines,
      operation,
      change.platform,
      target.type,
      target.id,
      change.accountId,
      change.adAccountId,
      change.input,
      change.diff,
    ]),
  }
}

/** v2 nests its error (`{ error: { code, message, details } }`); the web app reads v1's flat one. */
export function wireErrorOf(body: unknown): unknown {
  const error = isRecord(body) ? body.error : null
  if (!isRecord(error) || typeof error.message !== 'string') return body
  return {
    error: error.message,
    ...(typeof error.code === 'string' ? { code: error.code } : {}),
    ...(isRecord(error.details) ? { details: error.details } : {}),
  }
}

/** The failed items of a write that acts on a list, in each form v2 reports them, and how many items there were. */
function failedItemsOf(result: Json): { failed: Json[]; count: number; total: number } {
  const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : [])
  // The job of createCampaignStatusChange: totals, with an errorCode on each campaign that failed.
  if (isRecord(result.totals) && typeof result.totals.failed === 'number') {
    const failed = rows(result.results).filter((row) => row.errorCode !== undefined)
    return { failed, count: result.totals.failed, total: Array.isArray(result.results) ? result.results.length : result.totals.failed }
  }
  // Recommendations: one row per item, with its status.
  if (Array.isArray(result.data)) {
    const failed = rows(result.data).filter((row) => row.status === 'failed')
    return { failed, count: failed.length, total: result.data.length }
  }
  // Campaigns linked to a tracking destination: the ids done, and the refused ones with a reason.
  const failed = rows(result.failed)
  return { failed, count: failed.length, total: failed.length + (Array.isArray(result.succeeded) ? result.succeeded.length : 0) }
}

const textOf = (...values: unknown[]): string | undefined =>
  values.find((value): value is string => typeof value === 'string' && value !== '')

/** Whether these parts leave room for the rest of the sentence: the web app shows at most 600 characters of it (`relayedWords`). */
export const fits = (parts: string[], chars = 400): boolean => parts.join(', ').length <= chars

/** v2 confirms a write on a list also when items failed. The refusal v1 gave for it (`change_partly_applied`), or null when nothing failed. */
export function partFailureOf(result: unknown): { error: string; code: string; details: Json } | null {
  if (!isRecord(result)) return null
  const { failed, count, total } = failedItemsOf(result)
  if (count === 0) return null
  const named: string[] = []
  for (const row of failed.slice(0, 5)) {
    const said = [row.reason, row.error, isRecord(row.error) ? row.error.message : undefined, row.errorCode]
    const reason = said.map(relayedWords).find((words) => words !== null)
    const raw = said.find((one) => typeof one === 'string' && one !== '')
    if (raw && raw !== reason) relayedReason({ where: 'ad change, a failed item', said: raw })
    const name = relayedWords(textOf(row.platformCampaignId, row.campaignId, row.resourceName, row.id)) ?? 'an item'
    // The name alone when the reason is too long for the sentence.
    const item = [...(reason ? [`${name} (${reason})`] : []), name].find((one) => fits([...named, one]))
    if (reason && (!item || item === name))
      console.error(`ad change, a failed item, a reason that is too long to show: ${errorForLog(reason)}`)
    if (item) named.push(item)
  }
  const list = named.length > 0 ? `: ${named.join(', ')}${failed.length > named.length ? ', …' : ''}` : ''
  return {
    error: `${count} of ${Math.max(total, count)} items failed on the ad network${list}.${count < total ? ' The others did not fail.' : ''} Stage a new change for the items that failed.`,
    code: 'change_partly_applied',
    details: result,
  }
}
