/**
 * The staff alerts (staff-alert.ts) for the caps that the app counts itself: the brain's storage and the new chats of a day. The app
 * keeps no marks, so the audit row is the mark: it has an id made of the workspace, the cap, the window and the stage, and only the
 * request that wrote it logs the line.
 */
import { logger } from '../logger';
import { type Window, windowKey } from './counters';
import { recordStaffAlert, workspaceCost } from './pg';
import { alertLineText, alertStage, type CapUse, type StaffAlert } from './staff-alert';

/** Never throws: an alert that fails must not fail what the person does. The next one tries again. */
export async function pageStaff(workspaceId: string, use: CapUse, window: Window, now = new Date()): Promise<void> {
  const stage = alertStage(use);
  if (!stage) return;
  try {
    const alert: StaffAlert = {
      workspaceId,
      stage,
      cap: use.cap,
      window: windowKey(window, now),
      used: use.used,
      max: use.max,
      ...(use.refused ? { refused: true as const } : {}),
      costUsd: await workspaceCost(workspaceId, now),
    };
    if (await recordStaffAlert(alert, now)) logger.error(alertLineText(alert));
  } catch (error) {
    logger.error(`limits ${workspaceId}: a staff alert was not sent`, { cap: use.cap, stage, error });
  }
}
