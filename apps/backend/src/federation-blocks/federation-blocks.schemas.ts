import { z } from 'zod';
import { blockedDomainRuleSchema } from './blocked-domains.js';

/** The rule in a URL (`/admin/federation/blocks/:domain`), stored as it comes out. */
export const blockedDomainParamSchema = blockedDomainRuleSchema.describe(
  'A domain (`ru`, `someserver.ru`, `*.ru`, `рф`) or an IP address. A domain covers every name under it.',
);

/** `GET /admin/federation/blocks`. */
export const blockedDomainsQuerySchema = z.object({
  cursor: z
    .string()
    .max(253)
    .optional()
    .describe('`nextCursor` from the previous page; leave out for the first.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe('Rules per page.'),
});
export type BlockedDomainsQuery = z.infer<typeof blockedDomainsQuerySchema>;
