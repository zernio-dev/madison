import type { ZernioApi } from '@madison/core/zernio-api/client';

/**
 * What the sweep's sources read Zernio's public API with: the `get` of core's `ZernioApi` (`@madison/core/zernio-api`),
 * built from the Zernio API key. A 429 fails with reason `rate-limited`, and the sweep parks the rest of its sources.
 */
export type ZernioClient = Pick<ZernioApi, 'get'>;
