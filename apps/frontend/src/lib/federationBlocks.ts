import { api } from './api'

/** A rule of `GET /admin/federation/blocks`: a domain and every address under it, or an IP address. */
export type BlockedDomain = {
  /** As stored: lower case, Unicode names as punycode (`xn--p1ai`). */
  domain: string
  /** As people read it (`рф`). */
  unicodeDomain: string
  createdAt: string
}

/** The rules, in order of their domain (a page at a time: `usePaged`). */
export const BLOCKED_DOMAINS_PATH = '/admin/federation/blocks'

const rule = (domain: string) => `${BLOCKED_DOMAINS_PATH}/${encodeURIComponent(domain)}`

/** Blocks `domain` as typed (`*.ru`, `рф`); the server answers with the rule as stored. */
export const blockDomain = (domain: string) => api<BlockedDomain>(rule(domain), { method: 'PUT' })

export const unblockDomain = (domain: string) => api<void>(rule(domain), { method: 'DELETE' })
