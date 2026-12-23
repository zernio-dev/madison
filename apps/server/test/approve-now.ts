import type { CommitResult, StagedSet } from '../src/staging.ts'

type Store = {
  stagedSet: (id: string) => Promise<StagedSet>
  approve: (id: string, opts: { userEmail: string | null; seen: string }) => Promise<CommitResult>
}

/** A person who publishes what the chat's card shows now. A set that cannot be read has no card: the publish gives the reason. */
export async function approveNow(ws: Store, id: string, userEmail: string | null): Promise<CommitResult> {
  const seen = await ws.stagedSet(id).then(
    ({ version }) => version,
    () => '',
  )
  return ws.approve(id, { userEmail, seen })
}
