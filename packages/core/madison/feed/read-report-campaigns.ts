import { getDb } from '@madison/core/db';
import { reportDateOf, toReportCampaignRow } from '../report-figures';
import { listScorecardsForDate } from '../repositories/scorecards.repository';
import { findAccountSweep } from '../services/job-account';
import type { ReportCampaigns } from '../types';

/** Null when the report is of no account Madison watches. The scorecards are the ones scored on the report's date, biggest spender first. */
export async function readReportCampaigns({
  workspaceId,
  sweepId,
}: {
  workspaceId: string;
  sweepId: string;
}): Promise<ReportCampaigns | null> {
  const db = getDb();
  const found = await findAccountSweep(db, { workspaceId, sweepId });
  const sweep = found?.sweep;
  if (!found || !sweep?.report) return null;
  const { customerId } = found.account;
  const date = reportDateOf(sweep.report);
  const rows = await listScorecardsForDate(db, { workspaceId, customerId, date });
  return { date, rows: rows.map(toReportCampaignRow).sort((a, b) => b.spend - a.spend) };
}
