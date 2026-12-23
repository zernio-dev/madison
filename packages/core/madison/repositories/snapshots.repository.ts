import type { MadisonDb, SnapshotPayload } from '../types';
import { findState, saveState } from './state.repository';

export async function findLatestSnapshot(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<{ takenAt: Date; payload: SnapshotPayload } | null> {
  const state = await findState(db, { workspaceId, customerId });
  return state?.snapshot ? { takenAt: new Date(state.snapshot.takenAt), payload: state.snapshot.payload } : null;
}

export async function saveSnapshot(
  db: MadisonDb,
  { workspaceId, customerId, takenAt, payload }: { workspaceId: string; customerId: string; takenAt: Date; payload: SnapshotPayload },
): Promise<void> {
  await saveState(db, { workspaceId, customerId, state: { snapshot: { takenAt: takenAt.toISOString(), payload } } });
}
