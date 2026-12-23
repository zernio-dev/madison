import { z } from 'zod';

export const objectIdSchema = z.string().regex(/^[0-9a-f]{24}$/, { error: 'An id is 24 hexadecimal characters' });
