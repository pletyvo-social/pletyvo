import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import { canonicalHost } from './blocked-domains.js';

/** A key id in either signature header: `keyId="…"` or `keyid="…"`. */
const KEY_ID = /keyid="([^"]*)"/gi;
const keyIdSchema = z.url();

/**
 * More key ids than any signer uses (Fedify signs with one, RFC 9421 and
 * draft-cavage together with two): each would cost a check before the
 * request is turned away.
 */
export const MAX_SIGNATURE_KEYS = 8;
const keyIdsSchema = z.array(z.string()).max(MAX_SIGNATURE_KEYS);

/**
 * The hosts of the keys a request says it is signed with, each once: every
 * key id of its `Signature` (draft-cavage HTTP Signatures, as Mastodon
 * signs) and of its `Signature-Input` (RFC 9421, which may name several).
 * Unverified: good only for refusing a request, before anything is fetched
 * to check the signature. A key id that is no URL is skipped. Null when the
 * request names more than MAX_SIGNATURE_KEYS key ids.
 */
export function signatureKeyHosts(
  headers: IncomingHttpHeaders,
): string[] | null {
  const keyIds = [headers.signature, headers['signature-input']]
    .flatMap((header) => [header ?? []].flat())
    .flatMap((value) => [...value.matchAll(KEY_ID)].map(([, keyId]) => keyId));
  if (!keyIdsSchema.safeParse(keyIds).success) return null;
  const hosts = new Set<string>();
  for (const keyId of keyIds) {
    const url = keyIdSchema.safeParse(keyId);
    const host = url.success && canonicalHost(new URL(url.data).host);
    if (host) hosts.add(host);
  }
  return [...hosts];
}
