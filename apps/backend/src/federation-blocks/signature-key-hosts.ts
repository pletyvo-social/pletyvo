import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import { canonicalHost } from './blocked-domains.js';

/** A key id in either signature header: `keyId="…"` or `keyid="…"`. */
const KEY_ID = /keyid="([^"]*)"/gi;
const keyIdSchema = z.url();

/**
 * The hosts of the keys a request says it is signed with: every key id of
 * its `Signature` (draft-cavage HTTP Signatures, as Mastodon signs) and of
 * its `Signature-Input` (RFC 9421, which may name several). Unverified:
 * good only for refusing a request, before anything is fetched to check
 * the signature. A key id that is no URL is skipped.
 */
export function signatureKeyHosts(headers: IncomingHttpHeaders): string[] {
  const hosts: string[] = [];
  for (const header of [headers.signature, headers['signature-input']]) {
    for (const value of [header ?? []].flat()) {
      for (const [, keyId] of value.matchAll(KEY_ID)) {
        const url = keyIdSchema.safeParse(keyId);
        const host = url.success && canonicalHost(new URL(url.data).host);
        if (host) hosts.push(host);
      }
    }
  }
  return hosts;
}
