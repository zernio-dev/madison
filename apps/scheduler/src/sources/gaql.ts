import { z, type ZodType } from 'zod';
import type { SourceContext } from './types';

const gaqlPageSchema = z.object({
  data: z.array(z.unknown()),
  paging: z.object({ nextPageToken: z.string().nullable().optional() }).optional(),
});

const MAX_PAGES = 20;

/** Runs one GAQL query through the insights passthrough and follows `pageToken` to the end. */
export async function fetchGaqlRows<T>({
  context,
  query,
  rowSchema,
}: {
  context: SourceContext;
  query: string;
  rowSchema: ZodType<T>;
}): Promise<T[]> {
  const rows: T[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await context.client.get(
      '/api/v1/ads/insights',
      {
        accountId: context.config.socialAccountId,
        adAccountId: context.config.customerId,
        query,
        pageToken,
      },
      gaqlPageSchema,
    );
    for (const row of result.data) {
      const parsed = rowSchema.safeParse(row);
      if (parsed.success) rows.push(parsed.data);
    }
    pageToken = result.paging?.nextPageToken ?? undefined;
    if (!pageToken) break;
  }
  return rows;
}

export const idSchema = z.coerce.string();
export const numberSchema = z.coerce.number();
