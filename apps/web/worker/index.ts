import handler from 'vinext/server/fetch-handler';

import { withRequestDatabase } from '@madison/core/db/request-database';

import { registerCloudStores, type StoreBindings } from './cloud-stores';
import { failedAnswer } from './failure';
import { withSecurityHeaders } from './security-headers';

/**
 * The bindings read here: Worker bindings, not settings of packages/config. The cloud stores' bindings are registered
 * with the app here (cloud-stores.ts); vars and secrets are in process.env.
 */
interface Bindings extends StoreBindings {
  HYPERDRIVE: { connectionString: string };
  /** The staff login (no member of madison_tenant) for the reads across workspaces: packages/core/limits/pg.ts getStaffDb. */
  HYPERDRIVE_STAFF?: { connectionString: string };
}

interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/**
 * The Worker entry of the cloud web app (wrangler.jsonc `main`). Each request gets a database of its own on Hyperdrive
 * (packages/core/db/request-database.ts): a Worker must not share a connection between requests. vinext's fetch
 * handler then serves the request as `next start` would. Each answer gets the browser's security headers.
 */
export default {
  async fetch(request: Request, bindings: Bindings, ctx: WorkerContext): Promise<Response> {
    try {
      registerCloudStores(bindings);
      return withSecurityHeaders(
        await withRequestDatabase(
          bindings.HYPERDRIVE.connectionString,
          () => handler.fetch(request, bindings, ctx),
          bindings.HYPERDRIVE_STAFF?.connectionString,
        ),
      );
    } catch (error) {
      return withSecurityHeaders(failedAnswer(request, error));
    }
  },
};
