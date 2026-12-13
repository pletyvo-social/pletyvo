import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';

/**
 * `@name@server`, as people write a handle: the leading `@` may be left
 * out, and case doesn't matter. A server is a host name, with a port only
 * for tests and development. Both cases are in the character classes, not
 * an `i` flag: the pattern is published in the OpenAPI document, where
 * patterns have no flags.
 */
const ADDRESS_PATTERN =
  /^@?([^@\s/:]{1,100})@((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?::\d{1,5})?)$/;

export interface Address {
  name: string;
  /** Lower-case. */
  host: string;
}

/** An address (`@name@server`), read into its name and server. */
export const addressSchema = z
  .string()
  .trim()
  .max(320)
  .regex(ADDRESS_PATTERN, i18nIssueMessage('validation.address.format'))
  .transform((address): Address => {
    const [, name, host] = ADDRESS_PATTERN.exec(address)!;
    return { name, host: host.toLowerCase() };
  });

/** `value` read as an address, or null when it isn't one. */
export function parseAddress(value: string): Address | null {
  return addressSchema.safeParse(value).data ?? null;
}
