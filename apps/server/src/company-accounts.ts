// The ad accounts in the company's madison.yaml. A signed-in person picks one in the web app; the web app has
// the company folder read-only, so this service writes the file and commits it. The agent has no way here: the route needs
// the service's token, and its shell may not name this service (guard.ts).

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isMap, isSeq, parseDocument, type Document, type YAMLMap, type YAMLSeq } from 'yaml'
import { SAFE_GIT } from './agent-workspaces.ts'
import { LOCAL_MAIN, type Overlay } from './overlay.ts'
import { COMMIT_AUTHOR, type GitExec } from './staging.ts'

const FILE = 'madison.yaml'
/** The agent cannot read `madison.yaml`: it knows its ad accounts from the table in this file. */
const AGENT_FILE = 'CLAUDE.md'

const execFileAsync = promisify(execFile)
/** No hook of the company folder runs here, whoever put it there. */
const safeGit: GitExec = async (cwd, args) =>
  (await execFileAsync('git', [...SAFE_GIT, ...args], { cwd, encoding: 'utf8', timeout: 60_000 })).stdout

/** Why git failed, in one line: what it said itself, and not only the command. A login in a web address is left out. */
export function gitReason(err: unknown): string {
  const { stderr, message } = err as { stderr?: unknown; message?: unknown }
  const said = typeof stderr === 'string' && stderr.trim() !== '' ? stderr : String(message ?? err)
  return said
    .trim()
    .replace(/\/\/[^/\s]*@/g, '//')
    .replace(/\s*\n\s*/g, ' | ')
    .slice(0, 600)
}

export type AdPlatform = 'google' | 'meta'
export type AdAccount = {
  platform: AdPlatform
  customerId: string
  socialAccountId: string
  profileId: string
  currency: string
  timeZone: string
}

/** A change that cannot be made, with the reason for the person in the page. */
export class AccountsError extends Error {}

const ZERNIO_ID = /^[0-9a-f]{24}$/
const CUSTOMER_ID: Record<AdPlatform, RegExp> = { google: /^\d{1,20}$/, meta: /^act_\d{1,30}$/ }

export const isAdPlatform = (value: unknown): value is AdPlatform => value === 'google' || value === 'meta'

function isTimeZone(value: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: value }))
  } catch {
    return false
  }
}

/** The account of a request, or the reason it is refused: the same shapes as packages/core/madison/company-schema.ts. */
export function readAdAccount(platform: AdPlatform, body: unknown): AdAccount | string {
  const given = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const text = (key: string): string => (typeof given[key] === 'string' ? (given[key] as string) : '')
  const account = {
    platform,
    customerId: text('customerId'),
    socialAccountId: text('socialAccountId'),
    profileId: text('profileId'),
    currency: text('currency'),
    timeZone: text('timeZone'),
  }
  if (!CUSTOMER_ID[platform].test(account.customerId)) return 'customerId is not an ad account id of this platform'
  if (!ZERNIO_ID.test(account.socialAccountId)) return 'socialAccountId is not a Zernio id'
  if (!ZERNIO_ID.test(account.profileId)) return 'profileId is not a Zernio id'
  if (!/^[A-Z]{3}$/.test(account.currency)) return 'currency is not a currency code'
  if (!isTimeZone(account.timeZone)) return 'timeZone is not a time zone'
  return account
}

function accountsOf(doc: Document): YAMLSeq {
  if (!isMap(doc.contents)) throw new AccountsError(`${FILE} holds no settings`)
  const found = doc.get('accounts')
  if (found === undefined || found === null) {
    doc.set('accounts', doc.createNode([]))
    return doc.get('accounts') as YAMLSeq
  }
  if (!isSeq(found)) throw new AccountsError(`accounts in ${FILE} is not a list`)
  // `accounts: []`, as a new install has it, would keep its flow style: the first account would be written on the line of the key.
  if (found.items.length === 0) found.flow = false
  return found
}

const indexOfPlatform = (accounts: YAMLSeq, platform: AdPlatform): number =>
  accounts.items.findIndex((item) => isMap(item) && item.get('platform') === platform)

/**
 * `text` with `account` as the account of its platform. Another ad account starts with the default settings: the limits of
 * the old one are not its own. For the same ad account only the connection changes. Comments elsewhere stay.
 */
export function withAdAccount(text: string, account: AdAccount): string {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) throw new AccountsError(`${FILE} is not valid YAML`)
  const accounts = accountsOf(doc)
  const index = indexOfPlatform(accounts, account.platform)
  const current = index < 0 ? null : (accounts.items[index] as YAMLMap)
  if (current && String(current.get('customerId')) === account.customerId)
    for (const [key, value] of Object.entries(account)) current.set(key, value)
  else if (current) accounts.items[index] = doc.createNode(account)
  else accounts.add(doc.createNode(account))
  return doc.toString({ lineWidth: 0 })
}

/**
 * `text` without the account of `platform`. The last account stays: the page chooses an account, and does not go back to none. `alsoLast`:
 * Madison takes back a choice that was made just now, and there was none before it.
 */
export function withoutAdAccount(text: string, platform: AdPlatform, alsoLast = false): string {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) throw new AccountsError(`${FILE} is not valid YAML`)
  const accounts = accountsOf(doc)
  const index = indexOfPlatform(accounts, platform)
  if (index < 0) throw new AccountsError('Madison does not work on an ad account of this platform')
  if (accounts.items.length === 1 && !alsoLast) throw new AccountsError('Madison needs one ad account. Choose another one first')
  accounts.items.splice(index, 1)
  return doc.toString({ lineWidth: 0 })
}

/** The entry of `platform` in `text`, with its limits, checks and comments. Null when there is none. */
function entryOf(text: string, platform: AdPlatform): YAMLMap | null {
  const accounts = accountsOf(parseDocument(text))
  return (accounts.items[indexOfPlatform(accounts, platform)] as YAMLMap | undefined) ?? null
}

/** A person who got no answer presses again within this time. */
const SAME_TRY_MS = 10 * 60 * 1000

/** An ad account over one Zernio connection. */
type Choice = Pick<AdAccount, 'customerId' | 'socialAccountId'>
const isOf = (entry: YAMLMap | null, { customerId, socialAccountId }: Choice): boolean =>
  entry !== null && String(entry.get('customerId')) === customerId && entry.get('socialAccountId') === socialAccountId

/** `text` with `entry` in the place of the account of `platform`. */
function withEntry(text: string, platform: AdPlatform, entry: YAMLMap): string {
  const doc = parseDocument(text)
  const accounts = accountsOf(doc)
  accounts.items[indexOfPlatform(accounts, platform)] = entry
  return doc.toString({ lineWidth: 0 })
}

const ACCOUNTS_HEAD = /^\|\s*platform\s*\|\s*account id\s*\|\s*currency\s*\|\s*time zone\s*\|/i
const cellsOf = (row = ''): string[] =>
  row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())
const PLATFORM_NAME: Record<AdPlatform, string> = { google: 'Google Ads', meta: 'Meta Ads' }

/**
 * `text` (the company's CLAUDE.md) with `account` in the table of ad accounts, or without the row of `platform` when it is
 * null. The other columns are the company's own words: they stay for the same ad account only. Null when the table is not
 * there in the form of examples/company.
 */
export function withAccountRow(text: string, platform: AdPlatform, account: AdAccount | null): string | null {
  const lines = text.split('\n')
  const head = lines.findIndex((line) => ACCOUNTS_HEAD.test(line))
  if (head < 0 || !/^\|[\s|:-]+$/.test(lines[head + 1] ?? '')) return null
  let end = head + 2
  while (lines[end]?.startsWith('|')) end++
  const rows = lines.slice(head + 2, end)
  const isOfPlatform = (row: string): boolean => cellsOf(row)[0]?.toLowerCase().startsWith(platform) ?? false
  if (!account) return [...lines.slice(0, head + 2), ...rows.filter((row) => !isOfPlatform(row)), ...lines.slice(end)].join('\n')
  const idOf = (row: string | undefined): string => (cellsOf(row)[1] ?? '').replace(/`/g, '')
  const same = rows.findIndex((row) => isOfPlatform(row) && idOf(row) === account.customerId)
  const index = same >= 0 ? same : rows.findIndex(isOfPlatform)
  const current = same >= 0 ? cellsOf(rows[same]) : []
  const own = cellsOf(lines[head])
    .slice(4)
    .map((_, i) => current[4 + i] ?? '')
  rows.splice(
    index < 0 ? rows.length : index,
    index < 0 ? 0 : 1,
    `| ${[PLATFORM_NAME[platform], account.customerId, account.currency, account.timeZone, ...own].join(' | ')} |`,
  )
  return [...lines.slice(0, head + 2), ...rows, ...lines.slice(end)].join('\n')
}

export type Workspace = { id: string; name: string | null }

/** The name of a company as a person types it: trimmed, 1 to 80 characters, no control character. A message when it is not one. */
export function readCompanyName(value: unknown): string | { error: string } {
  if (typeof value !== 'string') return { error: 'name must be text' }
  const name = value.trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return { error: 'name has a control character' }
  if (name.length < 1 || name.length > 80) return { error: 'name must have 1 to 80 characters' }
  return name
}

/** The id that the settings have when they name none (packages/core/madison/company-defaults.ts). */
const DEFAULT_WORKSPACE_ID = 'madison'

/** The workspace of a settings text: its id (the default one when there is none) and its name. */
export function workspaceOf(text: string): Workspace {
  const doc = parseDocument(text)
  const workspace = doc.get('workspace')
  const read = (key: string): string | null =>
    isMap(workspace) && typeof workspace.get(key) === 'string' ? (workspace.get(key) as string) : null
  return { id: read('id') ?? DEFAULT_WORKSPACE_ID, name: read('name') }
}

/**
 * `text` with the company's name, and nothing else changed: the comments stay. The id never changes here. Every row in the
 * database carries it, the Zernio key of the first sign-in too, and a running Madison reads it only when it starts.
 */
export function withWorkspaceName(text: string, name: string): string {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) throw new AccountsError(`${FILE} is not valid YAML`)
  if (!isMap(doc.contents)) throw new AccountsError(`${FILE} holds no settings`)
  let workspace = doc.get('workspace')
  if (workspace === undefined || workspace === null) {
    doc.set('workspace', doc.createNode({}))
    workspace = doc.get('workspace')
  }
  if (!isMap(workspace)) throw new AccountsError(`workspace in ${FILE} is not a map`)
  workspace.set('name', name)
  return doc.toString({ lineWidth: 0 })
}

/** Runs one piece of git work in the company folder while nothing else does: the approved learnings reach its main too. */
export type Exclusive = <T>(fn: () => Promise<T>) => Promise<T>

/** One change after the other, for a folder that nothing else writes in. */
function ownQueue(): Exclusive {
  let chain: Promise<unknown> = Promise.resolve()
  return (fn) => {
    const run = chain.then(fn)
    chain = run.catch(() => {})
    return run
  }
}

type Git = (...args: string[]) => Promise<string>
type Change = { name: string; before: string; after: string }
/** The change of the agent's own file that goes with a change of the settings: null for none, false when it must but cannot. */
type AgentChange = (git: Git) => Promise<Change | null | false>

/** Writes the accounts of one company folder. */
export class CompanyAccounts {
  private dir: string
  private exec: GitExec
  private log: (msg: string) => void
  private exclusive: Exclusive
  private local: boolean
  /** The last choice of each platform, and the entry that it replaced: for `undo`. It is gone after a restart. */
  private lastChoice = new Map<AdPlatform, { choice: Choice; before: YAMLMap | null; at: number }>()

  /** `local`: the folder has no remote, so the commit on its own `main` is all. Else each change is pushed to its origin. */
  constructor(
    dir: string,
    log: (msg: string) => void,
    { exec = safeGit, exclusive = ownQueue(), local = false }: { exec?: GitExec; exclusive?: Exclusive; local?: boolean } = {},
  ) {
    this.dir = dir
    this.exec = exec
    this.log = log
    this.exclusive = exclusive
    this.local = local
  }

  /** False when the settings are saved but the agent's own list could not change: a person does that by hand. */
  async save(account: AdAccount): Promise<boolean> {
    let reached = false
    try {
      return await this.change(
        (text) => {
          const after = withAdAccount(text, account)
          const now = entryOf(text, account.platform)
          const last = this.lastChoice.get(account.platform)
          reached = true
          // A second try of the same choice keeps what was there before the first one.
          const again = last && isOf(now, last.choice) && isOf(now, account) && Date.now() - last.at < SAME_TRY_MS
          this.lastChoice.set(account.platform, { choice: account, before: again ? last.before : now, at: Date.now() })
          return after
        },
        `settings: work on ${account.platform} ad account ${account.customerId}`,
        (git) => this.agentFile(git, account.platform, account),
      )
    } catch (err) {
      // What is noted is then of an older choice, and not of this one.
      if (!reached) this.lastChoice.delete(account.platform)
      throw err
    }
  }

  remove(platform: AdPlatform, alsoLast = false): Promise<boolean> {
    return this.change(
      (text) => withoutAdAccount(text, platform, alsoLast),
      `settings: stop work on the ${platform} ad account`,
      (git) => this.agentFile(git, platform, null),
    )
  }

  /**
   * Takes back `choice`: the entry of before comes back as it was. Another ad account that a person chose since stays, and so does the
   * same one over another connection.
   * `undone` is false when this process does not know what was there before: then nothing changes.
   */
  async undo(platform: AdPlatform, choice: Choice): Promise<{ undone: boolean; agentKnows: boolean }> {
    let undone = true
    /** What the agent's own list gets. Undefined: it stays. */
    let row: AdAccount | null | undefined
    const agentKnows = await this.change(
      (text) => {
        if (!isOf(entryOf(text, platform), choice)) return text
        const last = this.lastChoice.get(platform)
        undone =
          last !== undefined && last.choice.customerId === choice.customerId && last.choice.socialAccountId === choice.socialAccountId
        if (!last || !undone) return text
        // A person can write the id with no quotes.
        const before =
          last.before && readAdAccount(platform, { ...last.before.toJSON(), customerId: String(last.before.get('customerId')) })
        row = typeof before === 'string' ? null : before
        return last.before ? withEntry(text, platform, last.before) : withoutAdAccount(text, platform, true)
      },
      `settings: take back the ${platform} ad account ${choice.customerId}`,
      async (git) => (row === undefined ? null : this.agentFile(git, platform, row)),
    )
    // Taken back now, so the note is used. A choice that stays keeps its own.
    if (row !== undefined) this.lastChoice.delete(platform)
    return { undone, agentKnows }
  }

  /** The company's name. Its id stays (`withWorkspaceName`). Returns the workspace that the file has after the change. */
  async saveWorkspaceName(name: string): Promise<Workspace> {
    await this.change(
      (text) => withWorkspaceName(text, name),
      `settings: the company is called ${name}`,
      async () => null,
      'the company name',
    )
    return workspaceOf(this.textOf(FILE) ?? '')
  }

  private change(edit: (text: string) => string, subject: string, agent: AgentChange, what = 'the ad account'): Promise<boolean> {
    return this.exclusive(() => this.write(edit, subject, agent, what))
  }

  /** The text of a file now; null when it is gone or cannot be read. */
  private textOf(name: string): string | null {
    try {
      return readFileSync(join(this.dir, name), 'utf8')
    } catch {
      return null
    }
  }

  /** In one step, because the web app and the scheduler may read the file at any moment. The other file has a name of its own, so it is never a person's. */
  private replace(name: string, text: string): void {
    const file = join(this.dir, name)
    const next = join(this.dir, `.${name}.${randomUUID()}.new`)
    try {
      writeFileSync(next, text, { flag: 'wx', mode: statSync(file).mode })
      renameSync(next, file)
    } finally {
      rmSync(next, { force: true })
    }
  }

  /** Why this service may not change a file of the company folder, or null. */
  private async problemOf(git: Git, name: string): Promise<string | null> {
    // A rename would put a normal file in its place.
    if (lstatSync(join(this.dir, name), { throwIfNoEntry: false })?.isSymbolicLink()) return 'is a link to another file'
    // Without it, a file that git ignores looks like one with no changes.
    if ((await git('ls-files', '--', name)).trim() === '') return 'is not in the git history of the company folder'
    return (await git('status', '--porcelain', '--', name)).trim() === '' ? null : 'has changes that are not committed'
  }

  /** The new text of the company's CLAUDE.md; null when nothing changes there, and false when it must but cannot, with the reason in the log. */
  private async agentFile(git: Git, platform: AdPlatform, account: AdAccount | null): Promise<Change | null | false> {
    const before = this.textOf(AGENT_FILE) ?? ''
    const after = withAccountRow(before, platform, account)
    const problem = after === null ? 'has no table of ad accounts' : await this.problemOf(git, AGENT_FILE)
    if (problem) this.log(`company folder: ${AGENT_FILE} ${problem}, so the agent's list of ad accounts is not changed. Change it by hand`)
    if (problem || after === null) return false
    return after === before ? null : { name: AGENT_FILE, before, after }
  }

  private async write(edit: (text: string) => string, subject: string, agent: AgentChange, what: string): Promise<boolean> {
    if (!existsSync(join(this.dir, FILE))) throw new AccountsError(`there is no ${FILE} in the company folder`)
    const git: Git = (...args) => this.exec(this.dir, args)
    const notSaved = (err: unknown): AccountsError => {
      this.log(`company folder: ${what} is not saved: ${gitReason(err)}`)
      return new AccountsError('the company folder did not take the change. The log of the agent service says why')
    }
    const checkFolder = async (): Promise<void> => {
      if ((await git('rev-parse', '--abbrev-ref', 'HEAD')).trim() !== 'main')
        throw new AccountsError('the company folder is not on its main branch')
      const problem = await this.problemOf(git, FILE)
      if (problem)
        throw new AccountsError(`${FILE} ${problem}. ${problem.startsWith('is a link') ? 'Put a normal file there' : 'Commit it'} first`)
    }
    await checkFolder()
    if (!this.local) {
      // Commits that came from another computer go first, or the push below is refused.
      await git('fetch', '-q', 'origin').catch((err: unknown) => {
        throw notSaved(err)
      })
      // The fetch can take a while, and the merge moves the branch that is checked out.
      await checkFolder()
      await git('merge', '-q', '--ff-only', 'origin/main').catch((err: unknown) => {
        throw notSaved(err)
      })
    }
    const before = this.textOf(FILE)
    if (before === null) throw new AccountsError(`there is no ${FILE} in the company folder`)
    // Again, after the text is read: a person can save the file or switch the branch while git works.
    await checkFolder()
    const settings: Change = { name: FILE, before, after: edit(before) }
    const agentFile = await agent(git)
    const agentKnows = agentFile !== false
    const changes = [...(settings.after === before ? [] : [settings]), ...(agentFile ? [agentFile] : [])]
    if (changes.length === 0) return agentKnows
    const names = changes.map(({ name }) => name)
    const head = (await git('rev-parse', 'HEAD')).trim()
    /** The commit of this change on main, or null: git can make it and fail after that, and a person can commit on top of it. */
    const ownCommit = async (): Promise<string | null> => {
      const commits = (await git('log', '--format=%H%x09%an <%ae>%x09%s', `${head}..refs/heads/main`))
        .trim()
        .split('\n')
        .map((line) => line.split('\t'))
      return commits.find(([, author, said]) => author === COMMIT_AUTHOR && said === subject)?.[0] ?? null
    }
    // From here to the end of the replacements nothing is awaited, so no other work of this service comes between.
    const changed = changes.filter(({ name, before: old }) => this.textOf(name) !== old).map(({ name }) => name)
    if (changed.length > 0)
      throw new AccountsError(
        `${changed.join(' and ')} changed at the same moment, so ${what} is not saved. Commit your change, then try again`,
      )
    let made: string | null = null
    let pushing = false
    try {
      for (const { name, after } of changes) this.replace(name, after)
      await git('commit', '-q', `--author=${COMMIT_AUTHOR}`, '-m', subject, '--', ...names)
      made = await ownCommit()
      if (made === null) throw new Error('the commit is not on main')
      // A text that a person saved before git read the file is in the commit: it must not be pushed.
      if (changes.some(({ name, after }) => this.textOf(name) !== after)) throw new Error('a file changed while git made the commit')
      // This commit, and not what is checked out now.
      pushing = !this.local
      if (pushing) await git('push', '-q', 'origin', `${made}:refs/heads/main`)
    } catch (err) {
      // The remote can take a push whose answer is lost, and then the next fetch would bring the change back.
      if (
        pushing &&
        (await git('fetch', '-q', 'origin')
          .then(() => git('merge-base', '--is-ancestor', made!, 'origin/main'))
          .then(
            () => true,
            () => false,
          ))
      ) {
        this.log(`company folder: ${subject}; the remote has it, but the push ended with: ${gitReason(err)}`)
        return agentKnows
      }
      // Before the push, another text in a file is perhaps in the commit too.
      const mixed = pushing ? [] : changes.filter(({ name, after }) => this.textOf(name) !== after).map(({ name }) => name)
      // All or nothing: a commit that is not in origin/main would stop everything Madison publishes later.
      made ??= await ownCommit().catch((error: unknown) => {
        this.log(`company folder: git does not say whether it made the commit: ${gitReason(error)}`)
        return null
      })
      // Only this commit goes, and only while it is the last one: a person can commit at the same moment, before it or after it.
      const undone =
        made === null ||
        (await git('update-ref', 'refs/heads/main', `${made}^`, made).then(
          () => true,
          () => false,
        ))
      if (!undone) {
        this.log(
          `company folder: ${subject}; git failed after the commit, which stays${this.local ? '' : ', and the next push takes it along'}: ${gitReason(err)}`,
        )
        if (mixed.length > 0)
          throw new AccountsError(
            `${mixed.join(' and ')} changed at the same moment, and the last commits of the company folder can have both changes. Look at them there`,
          )
        return agentKnows
      }
      // First of all, so that the log has it whatever fails below.
      const error = notSaved(err)
      // Written back from memory and not by git, which may be what does not work. Each file on its own: one that cannot be
      // written does not keep the other one changed. A text that a person saved meanwhile stays.
      const edited: string[] = []
      const stuck: string[] = []
      for (const { name, before: old, after } of changes) {
        const now = this.textOf(name)
        if (now !== after) {
          if (now !== old) edited.push(name)
          continue
        }
        try {
          this.replace(name, old)
        } catch (failure) {
          this.log(`company folder: ${name} did not get its old text back: ${gitReason(failure)}`)
          stuck.push(name)
        }
      }
      await git('reset', '-q', '--', ...names).catch((failure: unknown) =>
        this.log(`company folder: git may still have the change of ${names.join(' and ')} as staged: ${gitReason(failure)}`),
      )
      if (stuck.length > 0)
        throw new AccountsError(
          `${what} is not saved, but ${stuck.join(' and ')} in the company folder still has the change. Take it back there with git. The log of the agent service says why`,
        )
      if (edited.length > 0)
        throw new AccountsError(
          `${what} is not saved, and ${edited.join(' and ')} changed at the same moment. Look at the file in the company folder, and commit it`,
        )
      throw error
    }
    // The push moves origin/main here too; this only makes sure of it.
    if (!this.local) await git('fetch', '-q', 'origin').catch(() => {})
    this.log(`company folder: ${subject}`)
    return agentKnows
  }
}

/** Null where the settings are not a company folder of their own: Madison's own checkout is changed by a deploy only. */
export function companyAccounts(
  overlay: Pick<Overlay, 'split' | 'companyDir' | 'mainRef'> | null | undefined,
  log: (msg: string) => void,
  exclusive?: Exclusive,
): CompanyAccounts | null {
  return overlay?.split && existsSync(join(overlay.companyDir, FILE))
    ? new CompanyAccounts(overlay.companyDir, log, { exclusive, local: overlay.mainRef === LOCAL_MAIN })
    : null
}
