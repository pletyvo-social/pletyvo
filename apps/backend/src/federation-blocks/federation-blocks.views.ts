import { z } from 'zod';

/** A blocked domain as the Federations tab shows it. */
export const blockedDomainViewSchema = z
  .object({
    domain: z
      .string()
      .describe('The rule as stored: lower case, Unicode names as punycode.'),
    unicodeDomain: z
      .string()
      .describe('The rule as people read it (`рф` for `xn--p1ai`).'),
    createdAt: z.date().describe('When it was added.'),
  })
  .meta({ id: 'BlockedDomain' });
export type BlockedDomainView = z.infer<typeof blockedDomainViewSchema>;

export const blockedDomainPageSchema = z
  .object({
    items: z.array(blockedDomainViewSchema),
    nextCursor: z
      .string()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last.'),
  })
  .meta({ id: 'BlockedDomainPage' });
export type BlockedDomainPage = z.infer<typeof blockedDomainPageSchema>;
