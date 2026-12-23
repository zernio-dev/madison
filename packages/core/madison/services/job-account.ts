import type { MadisonConfig } from '../config';
import { findJob } from '../repositories/agent-jobs.repository';
import { findSweep } from '../repositories/sweeps.repository';
import type { AgentJobRow, MadisonDb, SweepRow } from '../types';
import { madisonWorkspaces, madisonWorkspace } from '../workspaces';

/**
 * The workspace and account pairs a job or sweep id may belong to: the workspace named, or every one (madison-agentd's
 * callbacks name only the job), and in each the account named or all of them, Google first. Every read stays inside one workspace.
 */
function candidates({
  workspaceId,
  customerId,
}: {
  workspaceId?: string;
  customerId?: string | null;
}): Array<{ workspaceId: string; account: MadisonConfig }> {
  const workspaces = workspaceId ? [madisonWorkspace(workspaceId)] : madisonWorkspaces();
  return workspaces.flatMap((workspace) =>
    workspace.accounts
      .filter((account) => !customerId || account.customerId === customerId)
      .map((account) => ({ workspaceId: workspace.id, account })),
  );
}

/** A job of one of the watched accounts, with that account: ids are unique, so the first account holding it is the one. */
export async function findAccountJob(
  db: MadisonDb,
  { workspaceId, jobId, customerId }: { workspaceId?: string; jobId: string; customerId?: string | null },
): Promise<{ job: AgentJobRow; account: MadisonConfig } | null> {
  for (const candidate of candidates({ workspaceId, customerId })) {
    const job = await findJob(db, { workspaceId: candidate.workspaceId, jobId, customerId: candidate.account.customerId });
    if (job) return { job, account: candidate.account };
  }
  return null;
}

/** A sweep of one of the watched accounts, with that account. */
export async function findAccountSweep(
  db: MadisonDb,
  { workspaceId, sweepId, customerId }: { workspaceId?: string; sweepId: string; customerId?: string | null },
): Promise<{ sweep: SweepRow; account: MadisonConfig } | null> {
  for (const candidate of candidates({ workspaceId, customerId })) {
    const sweep = await findSweep(db, { workspaceId: candidate.workspaceId, sweepId, customerId: candidate.account.customerId });
    if (sweep) return { sweep, account: candidate.account };
  }
  return null;
}
