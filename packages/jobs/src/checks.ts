// Rules a schema-valid result must also satisfy against the job's input: a schema cannot say that a
// findingId exists, that an alert points at a finding reviewed as important, or that a note names a
// campaign the input holds. A failure is the job error `invalid_result`; the app stores nothing from it.
// Campaign references are the exception: the report inputs carry only the campaigns that delivered, so a
// note, a watchlist entry or a campaign read naming another campaign is dropped with a log line.

type Row = Record<string, unknown>
type Log = (msg: string) => void
type Checker = (input: Row, result: Row, log: Log) => string | null

const asRow = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {})
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : [])
const ids = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

/** The campaigns a result may name: the input's `campaigns[]`, by `id` or `campaignId`. */
function inputCampaignIds(input: Row): Set<string> {
  return new Set(rows(input.campaigns).map((c) => String(c.id ?? c.campaignId)))
}

/** Every reviewed finding is in the input, once. Returns the reviews by finding id, or the problem. */
function checkReviews(input: Row, result: Row): { reviews: Map<string, Row>; findings: Map<string, Row> } | string {
  const findings = new Map(rows(input.findings).map((f) => [String(f.id), f]))
  const reviews = new Map<string, Row>()
  for (const [i, review] of rows(result.findings).entries()) {
    const id = String(review.findingId)
    if (!findings.has(id)) return `findings[${i}]: finding ${id} is not in the input`
    if (reviews.has(id)) return `findings[${i}]: finding ${id} is reviewed twice`
    reviews.set(id, review)
  }
  return { reviews, findings }
}

/**
 * An alert names at least one finding, each reviewed `important: true` in this result and, when both sides name a
 * campaign, on the alert's campaign: one alert covers one condition. The app keys the alert by its signal, so one
 * sent again for a standing condition rewrites the same alert; when that is worth doing is the prompt's call.
 */
function checkAlert(at: string, item: Row, reviews: Map<string, Row>, findings: Map<string, Row>): string | null {
  const findingIds = ids(item.findingIds)
  if (findingIds.length === 0) return `${at}: an alert needs at least one findingId`
  for (const id of findingIds) {
    const review = reviews.get(id)
    if (!review) return `${at}: finding ${id} is not reviewed in this result`
    if (review.important !== true) return `${at}: finding ${id} is not reviewed as important`
    const campaignId = asRow(findings.get(id)!.scope).campaignId
    if (typeof item.campaignId === 'string' && typeof campaignId === 'string' && campaignId !== item.campaignId) {
      return `${at}: finding ${id} is on campaign ${campaignId}, not ${item.campaignId}`
    }
  }
  return null
}

/**
 * The entries of `holder[key]` name input campaigns, one entry per campaign. An entry naming another campaign is
 * removed from `holder[key]` in place, with a log line, so the result sent back to the app no longer carries it;
 * a campaign named twice is the problem returned.
 */
function checkOnePerCampaign({
  path,
  holder,
  key,
  campaignIds,
  twice,
  log,
}: {
  path: string
  holder: Row
  key: string
  campaignIds: Set<string>
  twice: string
  log: Log
}): string | null {
  const seen = new Set<string>()
  const kept: Row[] = []
  for (const [i, entry] of rows(holder[key]).entries()) {
    const id = String(entry.campaignId)
    if (!campaignIds.has(id)) {
      log(`${path}[${i}]: dropped, campaign ${id} is not in the input`)
      continue
    }
    if (seen.has(id)) return `${path}[${i}]: campaign ${id} is ${twice} twice`
    seen.add(id)
    kept.push(entry)
  }
  if (Array.isArray(holder[key])) holder[key] = kept
  return null
}

const checkNotes = (result: Row, campaignIds: Set<string>, log: Log) =>
  checkOnePerCampaign({ path: 'notes', holder: result, key: 'notes', campaignIds, twice: 'noted', log })

/** The report's campaign reads (and, on the daily kind, its watchlist) name input campaigns once. */
function checkReport(result: Row, campaignIds: Set<string>, log: Log): string | null {
  const report = asRow(result.report)
  return (
    checkOnePerCampaign({ path: 'report.watchlist', holder: report, key: 'watchlist', campaignIds, twice: 'listed', log }) ??
    checkOnePerCampaign({ path: 'report.campaigns', holder: report, key: 'campaigns', campaignIds, twice: 'read', log })
  )
}

/** Hourly: reviews, alerts only, notes. */
function checkHourlyTriage(input: Row, result: Row, log: Log): string | null {
  const reviewed = checkReviews(input, result)
  if (typeof reviewed === 'string') return reviewed
  for (const [i, item] of rows(result.feedItems).entries()) {
    const at = `feedItems[${i}]`
    if (item.kind !== 'alert') return `${at}: kind must be alert, got ${String(item.kind)}`
    const problem = checkAlert(at, item, reviewed.reviews, reviewed.findings)
    if (problem) return problem
  }
  return checkNotes(result, inputCampaignIds(input), log)
}

/** Daily: reviews; exactly one brief; alerts as hourly; the report's watchlist and campaign reads, and the notes, name input campaigns once. */
function checkDailyReview(input: Row, result: Row, log: Log): string | null {
  const reviewed = checkReviews(input, result)
  if (typeof reviewed === 'string') return reviewed
  let briefs = 0
  for (const [i, item] of rows(result.feedItems).entries()) {
    const at = `feedItems[${i}]`
    if (item.kind === 'brief') briefs++
    else if (item.kind === 'alert') {
      const problem = checkAlert(at, item, reviewed.reviews, reviewed.findings)
      if (problem) return problem
    } else return `${at}: kind must be brief or alert, got ${String(item.kind)}`
  }
  if (briefs !== 1) return `feedItems: a daily review has exactly one brief, got ${briefs}`
  const campaignIds = inputCampaignIds(input)
  return checkReport(result, campaignIds, log) ?? checkNotes(result, campaignIds, log)
}

/** Weekly: the report's campaign reads and the notes name input campaigns once. */
function checkWeeklyReview(input: Row, result: Row, log: Log): string | null {
  const campaignIds = inputCampaignIds(input)
  return checkReport(result, campaignIds, log) ?? checkNotes(result, campaignIds, log)
}

/**
 * Keyword audit: notes name input campaigns once; an item reviewed twice keeps its first verdict.
 * An itemId outside the input is fine (she may query the table for the rest); the app skips one the audit does not hold.
 */
function checkKeywordAudit(input: Row, result: Row, log: Log): string | null {
  const campaignIds = inputCampaignIds(input)
  const seen = new Set<string>()
  if (Array.isArray(result.items)) {
    result.items = rows(result.items).filter((item, i) => {
      const id = String(item.itemId)
      if (seen.has(id)) log(`items[${i}]: dropped, item ${id} is reviewed twice`)
      return !seen.has(id) && Boolean(seen.add(id))
    })
  }
  return checkNotes(result, campaignIds, log)
}

const CHECKS: Record<string, Checker> = {
  'hourly-triage': checkHourlyTriage,
  'daily-review': checkDailyReview,
  'weekly-review': checkWeeklyReview,
  'keyword-audit': checkKeywordAudit,
}

/**
 * Null when the result is consistent with the input (or the kind has no rules), else the first problem. Entries
 * naming a campaign the input does not hold are removed from `result` in place and logged, never a problem.
 */
export function checkJobConsistency(kind: string, input: unknown, result: Row, log: Log = () => {}): string | null {
  const check = CHECKS[kind]
  return check ? check(asRow(input), result, log) : null
}
