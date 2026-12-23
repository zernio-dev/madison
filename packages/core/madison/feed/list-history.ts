import { getDb } from '@madison/core/db';
import { madisonTimeZoneOf } from '../config';
import { countEvents, listEvents } from '../repositories/events.repository';
import { findFindingsByIds } from '../repositories/findings.repository';
import type { MadisonHistoryQuery } from '../schemas';
import type { HistoryPage } from '../types';
import { buildHistory } from './build-history';
import { toFeedFilter, toProblem } from './map-rows';

export async function listHistory({
  limit,
  skip,
  severity,
  type,
  now = new Date(),
  ...window
}: MadisonHistoryQuery & { workspaceId: string; now?: Date }): Promise<HistoryPage> {
  const db = getDb();
  const filter = { ...toFeedFilter({ ...window, now }), severity, type, withoutChanges: true };
  const [events, total] = await Promise.all([listEvents(db, { ...filter, limit, offset: skip }), countEvents(db, filter)]);
  const findings = await findFindingsByIds(db, {
    workspaceId: window.workspaceId,
    ids: [...new Set(events.flatMap((event) => (event.findingId ? [event.findingId] : [])))],
  });
  return {
    items: buildHistory({ problems: findings.map((row) => toProblem({ row })), events, timeZone: madisonTimeZoneOf(window.platform) }),
    total,
  };
}
