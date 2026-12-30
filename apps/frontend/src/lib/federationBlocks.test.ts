import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockDomain, unblockDomain } from './federationBlocks'

const ADMIN = '0193a1c2-7d4e-7000-8000-000000000009'

/** Answers every request with `status`; gives what reached the server. */
function server(status = 200) {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(status === 204 ? null : JSON.stringify({ domain: 'ru', unicodeDomain: 'ru', createdAt: '' }), { status }),
  )
  vi.stubGlobal('fetch', fetch)
  return () => fetch.mock.calls.map(([url, init]) => `${init.method} ${url}`)
}

afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

describe('federationBlocks', () => {
  it('blocks a domain at its own address, as typed', async () => {
    signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
    const sent = server()
    await blockDomain('*.ru')
    expect(sent()).toEqual(['PUT /api/v1/admin/federation/blocks/*.ru'])
  })

  it('unblocks a Unicode domain, its address encoded', async () => {
    signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
    const sent = server(204)
    await unblockDomain('рф')
    expect(sent()).toEqual(['DELETE /api/v1/admin/federation/blocks/%D1%80%D1%84'])
  })
})
