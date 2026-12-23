import type { CallbackTarget } from './config.ts'

/** The app purges up to 100 chats a run, each after madison-agentd purged it; the route may take 300 s. */
const APP_PURGE_TIMEOUT_MS = 300_000

/**
 * The daily purge, in the apps: each named callback app removes the chats deleted more than 30 days ago from
 * its database, and asks this service to purge each one first (DELETE /sessions/:id?purge=true); it also removes the
 * routines deleted more than 30 days ago, which this service never holds. Only the named apps are
 * asked; the default app is one of them since ZERNIO-4127 (`DEFAULT_CALLBACK_APP`), or Zernio, which keeps no chats. A failure is logged; the next day's run tries again.
 */
export async function askAppsToPurge({
  apps,
  log,
  fetchImpl = fetch,
}: {
  apps: Record<string, CallbackTarget>
  log: (msg: string) => void
  fetchImpl?: typeof fetch
}): Promise<void> {
  for (const [name, target] of Object.entries(apps)) {
    try {
      const res = await fetchImpl(`${target.baseUrl}/api/internal/madison/purge-deleted-chats`, {
        method: 'POST',
        headers: { authorization: `Bearer ${target.token ?? ''}` },
        signal: AbortSignal.timeout(APP_PURGE_TIMEOUT_MS),
      })
      const body = await res.text().catch(() => '')
      if (res.ok) log(`purge: app ${name} answered ${body.slice(0, 200)}`)
      else log(`purge: app ${name} answered ${res.status} ${body.slice(0, 200)}`)
    } catch (err) {
      log(`purge: app ${name} unreachable: ${(err as Error).message}`)
    }
  }
}
