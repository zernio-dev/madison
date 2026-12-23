import { z } from 'zod';
import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';

const hourlyWindowsSchema = z.object({ hourlyWindows: z.boolean() });

/**
 * Whether Zernio keeps hourly numbers for the ad account. Without them it refuses every rule with an hourly window
 * (`readsHourlyWindow` in rules/definitions.ts). A failed read throws: it never counts as "no".
 */
export async function readHourlyWindows({
  config,
  client,
}: {
  config: Pick<MadisonConfig, 'socialAccountId' | 'customerId'>;
  client: Pick<ZernioApi, 'get'>;
}): Promise<boolean> {
  return (
    await client.get(
      '/api/v1/ads/rules/hourly-windows',
      { accountId: config.socialAccountId, adAccountId: config.customerId },
      hourlyWindowsSchema,
    )
  ).hourlyWindows;
}
