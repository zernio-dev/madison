import { zernioReads } from '../../ads/zernio-reads';
import type { MetaObjects } from '../meta-activity';
import type { MadisonDb } from '../types';

/**
 * Where the ads sync places ads and ad sets, removed ones included: the platforms' live lists no longer name those.
 * Zernio holds them, so this reads through the registered `ZernioReads` (Zernio's API), not Madison's `db`; the
 * parameter stays so the scheduler's calls keep their shape.
 */
export async function findMetaObjects(
  _db: MadisonDb,
  query: { customerId: string; adIds: string[]; adSetIds: string[] },
): Promise<MetaObjects> {
  return zernioReads().findMetaObjects(query);
}
