// The sites that a scheduled run may open. Nobody watches such a run, so it opens only the sites that a person named in the text of the
// routine, and the company's own website. The scheduler writes them in the last lines of the run's message (sitesLine), after everything
// else; the agent service and the cloud read them there (sitesOfRun). A chat with a person in it opens any public page.

import { UNATTENDED_MARK } from './agent-actions.ts'

/** More than a routine needs; a refusal shows the first ones. */
const MAX_SITES = 200
const SHOWN_SITES = 10
const LINE = 'Sites whose pages this run may open: '
const NONE = 'none'
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/

/** A whole address. Its first group ends where the path starts: the host, a port, and signs of the text around it. */
const URLS = /https?:\/\/([^\s/?#\\<>"'`()[\]{}|,;]*)[^\s<>"'`()[\]{}|\\^,;]*/giu
/** The host at the start of that group. A sign that is in no host (a quote, a star, a bracket) ends it. */
const HOST_START = /^[\p{L}\p{M}\p{N}.-]+/u
/** An address with an "@" before its path starts, from `lastIndex`. */
const USER_NAME = /https?:\/\/[^\s/?#\\]*@/iy
/** The host goes on: a browser takes these signs as a part of it, and "%" as a coded sign. At the end of an address they are of the text. It
 * reads a wide full stop as a dot too: before a Latin letter it is one, else it ends a sentence. */
const GOES_ON = /^(?:[_~$&+=!*.\p{Cf}-]*[\p{L}\p{N}%]|[\u3002\uff0e\uff61][a-z0-9])/iu
/** A bare domain name: not a part of a longer word, of an email address or of a path. */
const NAMES =
  /(?<![\p{L}\p{N}@._/~-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+\p{L}{2,63}(?![\p{L}\p{N}@_-]|\.[\p{L}\p{N}])/giu
/** Ends of file names that are, or can be, top-level domains too: "company.md" in a text is a file. As a whole address it is a site. */
const FILE_ENDS = new Set(
  'md mdx zip sh py rs pl ps so mov cc java js ts tsx jsx css html htm xml json yaml yml toml csv tsv txt log pdf doc docx xls xlsx ppt pptx png jpg jpeg gif svg webp mp3 mp4'.split(
    ' ',
  ),
)
/** A field of an ads report or a table, such as campaign.id or segments.date: also a possible site, so it counts as a whole address only. */
const FIELD =
  /^(?:accounts?|ads?|adsets?|assets?|audiences?|budgets?|campaigns?|clients?|company|contacts?|conversions?|creatives?|customers?|data|deals?|events?|insights?|items?|keywords?|labels?|leads?|metrics?|orders?|pages?|posts?|products?|queries|query|results?|rows?|segments?|terms?|users?)\.(?!(?:com|net|org)$)[a-z]+$/i

/** `www.` in front makes no other site; any other name does. */
const site = (host: string): string =>
  host
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '')

/** The site of a web address; null when it has no domain name, or a user name in it. */
function siteOf(address: string): string | null {
  try {
    const url = new URL(address)
    const host = site(url.hostname)
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && HOST.test(host) ? host : null
  } catch {
    return null
  }
}

/** The sites that a text names, as whole addresses or as bare names, in their order. */
export function sitesNamed(text: string): string[] {
  const found = new Set<string>()
  const rest = text.replace(URLS, (_address, start: string, at: number) => {
    // With an "@" before the path, what looks like the host can be a user name.
    USER_NAME.lastIndex = at
    const name = USER_NAME.test(text) ? undefined : HOST_START.exec(start)?.[0]
    const whole = name !== undefined && !GOES_ON.test(start.slice(name.length))
    const host = whole ? siteOf(`https://${name.replace(/[.-]+$/, '')}`) : null
    if (host) found.add(host)
    return ' '
  })
  for (const [name] of rest.matchAll(NAMES)) {
    if (FILE_ENDS.has(name.slice(name.lastIndexOf('.') + 1).toLowerCase()) || FIELD.test(name)) continue
    const host = siteOf(`https://${name}`)
    if (host) found.add(host)
  }
  return [...found].slice(0, MAX_SITES)
}

/** The last lines of an unattended message. `website`: the company's own, as a person typed it in the set-up. */
export function sitesLine({ prompt, website }: { prompt: string; website?: string | null }): string {
  const own = website ? siteOf(website) : null
  const sites = [...new Set([...(own ? [own] : []), ...sitesNamed(prompt)])]
  return `${LINE}${sites.length > 0 ? sites.join(', ') : NONE}. If you need a page of another site, leave it out, and say in the summary which one. Staff add a site with its whole address (https://…) in the text of the routine.`
}

/** The sites that the run of a message may open; null when a person is in the chat: any public page. */
export function sitesOfRun(message: string): readonly string[] | null {
  const mark = message.lastIndexOf(UNATTENDED_MARK)
  if (mark < 0) return null
  // After the mark stand only lines that Madison wrote. A message with no list, of an older scheduler, opens nothing.
  const at = message.indexOf(`\n${LINE}`, mark)
  if (at < 0) return []
  const list = message
    .slice(at + 1 + LINE.length)
    .split('\n', 1)[0]!
    .split('. ', 1)[0]!
  return list.split(', ').filter((one) => HOST.test(one))
}

function only(sites: readonly string[]): string {
  const more = sites.length > SHOWN_SITES ? ` and ${sites.length - SHOWN_SITES} more` : ''
  return `It can open only the sites that it was given: ${sites.length > 0 ? sites.slice(0, SHOWN_SITES).join(', ') : NONE}${more}.`
}

/** Why a run does not open a page, for the model; null when it may. `sites`: what sitesOfRun says. */
export function siteRefusal(sites: readonly string[] | null, host: string): string | null {
  if (sites === null || sites.includes(site(host))) return null
  return `This page of ${host} was left out. Nobody watches this scheduled routine. ${only(sites)} Go on with the rest. In your answer say in plain words which page was left out, and that staff can add its whole address (https://…) to the text of the routine.`
}

/** The same for the person who reads the chat of the run. */
export const siteLeftOut = (sites: readonly string[], host: string): string =>
  `A page of ${host} was left out. This was a scheduled run of a routine. ${only(sites)} Add the whole address (https://…) to the text of the routine if it needs that page.`
