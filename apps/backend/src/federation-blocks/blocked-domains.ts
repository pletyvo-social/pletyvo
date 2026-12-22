import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { z } from 'zod';

/**
 * Servers blocked by domain: what a rule is, and which rules a host falls
 * under. A rule is a domain, which covers itself and every name under it
 * (`ru` covers `ru` and every `*.ru`; `someserver.ru` covers
 * `a.someserver.ru` too), or an IP address, which covers that address
 * alone. Rules and hosts are compared in one form: lower case, no port, no
 * IPv6 brackets, no trailing dot, Unicode names as punycode (`рф` is
 * `xn--p1ai`).
 */

/**
 * A host as requests and URLs carry it (`A.Example.ORG.:443`, `[::1]:3000`,
 * `сервер.рф`) in the form rules are written in; null for what is no host
 * (a path, a space).
 */
export function canonicalHost(host: string): string | null {
  let url: URL;
  try {
    // A bare IPv6 address (`::1`, as rules and canonical hosts write it).
    url = new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}`);
  } catch {
    return null;
  }
  // `a/b` parses as the host `a` with a path: not a host.
  if (url.href !== `http://${url.host}/`) return null;
  const name = url.hostname.replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
  return name || null;
}

/**
 * The rules that would cover `host` (in canonical form): an IP's is the
 * address alone, a name's are the name and every suffix of it on a label
 * boundary, longest first (`a.b.ru`: `a.b.ru`, `b.ru`, `ru`).
 */
export function hostCandidates(host: string): string[] {
  if (isIP(host)) return [host];
  const labels = host.split('.');
  return labels.map((_label, index) => labels.slice(index).join('.'));
}

/** Whether `rule` covers `host`, both in canonical form. */
export function ruleMatches(rule: string, host: string): boolean {
  return hostCandidates(host).includes(rule);
}

/** A DNS name in ASCII: labels of letters, digits and inner hyphens. */
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const hostnameRule = z
  .string()
  // domainToASCII() reads a URL's host: it stops at these, and `ru/x` would be `ru`.
  .regex(/^[^/?#\\]*$/)
  .transform((name) => domainToASCII(name))
  .pipe(
    z
      .string()
      .min(1)
      .max(253)
      .regex(new RegExp(`^(?:${LABEL}\\.)*${LABEL}$`)),
  );

/**
 * A rule as an administrator types it, in the form it is stored in: a
 * leading `*.` and a trailing dot dropped (`*.ru` is `ru`), an IPv6
 * address without brackets and shortened (`0:…:1` is `::1`). No scheme,
 * path, port or other wildcard.
 */
export const blockedDomainRuleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(300)
  .transform((rule) =>
    rule
      .replace(/^\*\./, '')
      .replace(/\.$/, '')
      .replace(/^\[(.*)\]$/, '$1'),
  )
  .pipe(
    z.union([
      z.ipv4(),
      z
        .ipv6()
        .transform((ip) => new URL(`http://[${ip}]`).hostname.slice(1, -1)),
      hostnameRule,
    ]),
  );
