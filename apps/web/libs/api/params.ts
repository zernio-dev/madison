import { type NextRequest, NextResponse } from 'next/server';
import type { z } from 'zod';

import { requireStaffApi, type StaffCaller } from '@/libs/auth';

import { NO_STORE, readJsonBody, zodToApiError } from './route';

/** The dynamic segment of a route, as Next passes it to the handler. */
export type Segment<T extends Record<string, string> = { id: string }> = { params: Promise<T> };

/** The route's dynamic segment, checked by `schema`; a bad one is a 400 that names the field. */
export async function parseParams<S extends z.ZodType>(segment: Segment<Record<string, string>>, schema: S): Promise<z.infer<S>> {
  const params = await segment.params;
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw zodToApiError(parsed.error, { input: params });
  return parsed.data;
}

/** The query string, checked by `schema`. */
export function parseQuery<S extends z.ZodType>(req: NextRequest, schema: S): z.infer<S> {
  const input = Object.fromEntries(req.nextUrl.searchParams);
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  return parsed.data;
}

/** The JSON body, checked by `schema`. */
export async function parseBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const input = await readJsonBody(req);
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  return parsed.data;
}

/**
 * A GET of one page of a list: staff only, the query checked by `schema`, read in the caller's workspace.
 * Replaces the list route of Zernio's API.
 */
export async function respondWithList<S extends z.ZodType, TPage>({
  req,
  querySchema,
  list,
}: {
  req: NextRequest;
  querySchema: S;
  list: (query: z.infer<S>, staff: StaffCaller) => Promise<TPage>;
}): Promise<NextResponse> {
  const staff = await requireStaffApi();
  const query = parseQuery(req, querySchema);
  return NextResponse.json(await list(query, staff), { headers: NO_STORE });
}
