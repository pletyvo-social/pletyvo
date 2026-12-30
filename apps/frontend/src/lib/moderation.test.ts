import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { banUser, blockUser, listModeratedUsers, unbanUser, unblockUser, unverifyUser, verifyUser } from './moderation'

const ADMIN = '0193a1c2-7d4e-7000-8000-000000000009'

/** Answers every request with `body`; gives what reached the server. */
function server(body: unknown) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  return () =>
    fetch.mock.calls.map(([url, init]) => ({
      request: `${init.method} ${url}`,
      body: init.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    }))
}

afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

describe('moderation', () => {
  it('lists people by filter, name and cursor', async () => {
    signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
    const sent = server({ items: [], nextCursor: null })

    await listModeratedUsers({ filter: 'blocked', q: 'ol ena' })
    await listModeratedUsers({ filter: 'all', cursor: '0193a1c2-7d4e-7000-8000-000000000001' })

    expect(sent().map((s) => s.request)).toEqual([
      'GET /api/v1/admin/users?filter=blocked&q=ol+ena',
      'GET /api/v1/admin/users?filter=all&cursor=0193a1c2-7d4e-7000-8000-000000000001',
    ])
  })

  it('acts on one person at their own address', async () => {
    signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
    const sent = server({})
    const block = { until: '2026-12-21T14:00:00.000Z', reason: 'Spam' }

    await blockUser('olena', block)
    await unblockUser('olena')
    await banUser('olena')
    await unbanUser('olena')
    await verifyUser('olena')
    await unverifyUser('olena')

    expect(sent()).toEqual([
      { request: 'PUT /api/v1/admin/users/olena/block', body: block },
      { request: 'DELETE /api/v1/admin/users/olena/block', body: undefined },
      { request: 'PUT /api/v1/admin/users/olena/ban', body: undefined },
      { request: 'DELETE /api/v1/admin/users/olena/ban', body: undefined },
      { request: 'PUT /api/v1/admin/users/olena/verified', body: undefined },
      { request: 'DELETE /api/v1/admin/users/olena/verified', body: undefined },
    ])
  })
})
