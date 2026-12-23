import { getDb } from '../../db';
import type { MadisonConfig } from '../config';
import { type AlertPlan, readAlertPlan } from '../services/update-own-alerts';
import type { MadisonDb } from '../types';
import { ownRulesApis } from '../user-rules/zernio-rules-api';
import { seeConnection } from './setup-access';
import { ownIdsOf } from './setup-rules';

/** What one ad account's alerts need to go from `before` to `after`. Null when Madison has none there: they are made later, from the settings of then. */
export async function planAccount({
  db = getDb(),
  before,
  after,
  written,
}: {
  db?: MadisonDb;
  before: MadisonConfig;
  after: MadisonConfig;
  written: Record<string, string[]>;
}): Promise<AlertPlan | null> {
  const { api, v2 } = ownRulesApis();
  const ownIds = await ownIdsOf({ db, config: after, api });
  if (Object.keys(ownIds).length === 0) return null;
  // Zernio lists no rules for a key that does not see the connection: that must not read as "nothing to change".
  await seeConnection({ config: after, v2 });
  return readAlertPlan({ before, after, ownIds, written, api });
}
