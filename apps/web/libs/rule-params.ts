import { z } from 'zod';

const zernioId = (error: string) => z.string().regex(/^[0-9a-f]{24}$/, { error });

/** The id of a rule in Zernio, as a route segment. */
export const ruleParams = z.object({ id: zernioId('must be a rule id') });
export const approvalParams = ruleParams.extend({ approvalId: zernioId('must be an approval id') });
/** A change is the id of the rule's check and its place in that check. */
export const changeParams = z.object({ changeId: z.string().regex(/^[0-9a-f]{24}-\d{1,4}$/, { error: 'must be a change id' }) });
