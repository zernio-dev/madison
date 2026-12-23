import { z } from 'zod';

/** A chat report's id, as its page (`/reports/:id`) and its JSON (`/api/reports/chat/:id`) take it: 24 lowercase hex. */
export const chatReportParamsSchema = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/, { error: 'Invalid report id format' }) });
