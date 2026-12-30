// How many changes go to Zernio in one call, and how long an ad account holds up its next one.

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The size of one call. All the numbers are here.
 *
 * `changes`: the most that Zernio takes in one call, for all ad accounts together.
 *
 * `points`: the most for one Meta ad account. Zernio makes one ad at a time there, and a job that waits for more than about 40 minutes for its turn
 * fails. Measured in December 2026, for jobs that were alone in their ad account (middle / 95 of 100 / slowest):
 * - an ad with one picture: 15 s / 23 s / 35 s;
 * - an ad with a video: 30 s / 54 s / 175 s;
 * - several creatives or a carousel: 14 s / 61 s / 75 s.
 * A job that waits looks for its turn about once a minute, so up to 60 s come between two ads. By that, about 25 pictures or 10 videos fit in
 * the 40 minutes. It is calculated from the times above, and not measured with jobs that wait.
 */
export type CallSize = { changes: number; points: number }
export const CALL_SIZE: CallSize = { changes: 50, points: 20 }
const PICTURE = 1
/** Also an ad whose kind is not known. */
const SLOW = 2

/** Zernio ends a job that did not end by itself after 60 minutes: one that still runs then holds up its ad account no more. */
export const JOB_MOST_MS = 65 * 60_000

const META: readonly unknown[] = ['facebook', 'instagram', 'meta', 'metaads']
/** What makes something on Meta and is no ad. */
const NO_AD: readonly unknown[] = ['campaign_create', 'ad_set_create']
const isOneOf = (fields: string[], pattern: RegExp) => fields.some((field) => pattern.test(field))

/**
 * What a change counts in the call of its Meta ad account: an ad that it makes there, or a new creative of one. 0 for all else, which needs no
 * turn. `change` is the one that the page shows (ad-changes-v2.ts).
 */
export function pointsOf({ creates, platform, type, diff }: Json): number {
  if (!META.includes(platform)) return 0
  const fields = Array.isArray(diff) ? diff.flatMap((entry) => (isRecord(entry) ? [String(entry.field)] : [])) : []
  if (creates !== true) return isOneOf(fields, /^creatives?(?:\.|$)/) ? SLOW : 0
  if (NO_AD.includes(type)) return 0
  const isPicture = isOneOf(fields, /^image(?:Url|Hash)?(?:\.|$)/) && !isOneOf(fields, /video|creatives|carousel|cards|imageUrls/i)
  return isPicture ? PICTURE : SLOW
}

/** One ad account, by Zernio's own id when the change has it, also when it is written in another way: `act_123`, `123-456-7890`. */
export const accountOf = ({ platform, adAccountId, zernioAdAccountId }: Json): string => {
  const account = String(zernioAdAccountId ?? adAccountId)
    .toLowerCase()
    .replace(/^act_/, '')
    .replace(/[^a-z0-9]/g, '')
  return `${META.includes(platform) ? 'meta' : String(platform)}:${account}`
}
