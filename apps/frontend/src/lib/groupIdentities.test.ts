import { clearSession } from '@pletyvo/api-client/session'
import { device } from '@pletyvo/api-client/test/device'
import type { GroupView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import { type LoadedGroupIdentities, useGroupIdentities } from './groupIdentities'
import { MyProfileContext, type MyProfileStore } from './myProfile'
import { rememberIdentity } from './personas'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const store = { profile: { username: 'olena', handle: '@olena@pletyvo.test', displayName: 'Олена' }, save: vi.fn() } as unknown as MyProfileStore
const group = (slug: string, status: 'active' | 'requested' | null = 'active') =>
  ({ id: `g-${slug}`, slug, membership: status && { status }, permissions: { writeAsGroup: false } }) as unknown as GroupView
const mine = (slug: string) => `/groups/${slug}/personas/mine`
const personas = (...ids: string[]) => ({ items: ids.map((id) => ({ actor: { id }, ownerVisibleTo: 'moderators' })) })

describe('useGroupIdentities', () => {
  let root: Root
  let ids: LoadedGroupIdentities

  function Probe({ slug, view }: { slug: string; view: GroupView | null }) {
    ids = useGroupIdentities(slug, view)
    return null
  }
  const show = (slug: string, view: GroupView | null) =>
    act(() => root.render(createElement(MyProfileContext, { value: store }, createElement(Probe, { slug, view }))))
  const keys = () => ids.identities.map((identity) => identity.key)

  beforeEach(() => {
    clearSession()
    device.reset()
    server = askedServer()
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('reads the personas of an active member once, and nothing before or for anyone else', async () => {
    show('rowers', null)
    show('rowers', group('rowers', 'requested'))
    expect(server.asked).toEqual([])
    expect(keys()).toEqual(['me'])

    show('rowers', group('rowers'))
    // Nothing was remembered: the user writes as themselves, without waiting.
    expect(ids).toMatchObject({ waiting: false, failed: false, chosen: { key: 'me' } })
    await server.answer(mine('rowers'), personas('p1', 'p2'))
    expect(keys()).toEqual(['me', 'p1', 'p2'])
    show('rowers', { ...group('rowers') })
    expect(server.asked).toEqual([`GET ${mine('rowers')}`])
  })

  it('waits for the one remembered here, says when it couldn’t be read, and asks again', async () => {
    rememberIdentity('rowers', 'p1')
    show('rowers', group('rowers'))
    expect(ids).toMatchObject({ waiting: true, failed: false })
    await server.fail(mine('rowers'), new Error('lost'))
    expect(ids).toMatchObject({ waiting: true, failed: true })

    act(() => ids.retry())
    expect(ids).toMatchObject({ waiting: true, failed: false })
    await server.answer(mine('rowers'), personas('p1'))
    expect(ids).toMatchObject({ waiting: false, failed: false, chosen: { key: 'p1' } })
    expect(server.asked).toHaveLength(2)
  })

  it('doesn’t wait for a profile that can’t be: of someone who left, or one deleted since', async () => {
    rememberIdentity('rowers', 'p1')
    show('rowers', null)
    expect(ids.waiting).toBe(false)
    show('rowers', group('rowers', null))
    expect(ids).toMatchObject({ waiting: false, chosen: { key: 'me' } })

    show('rowers', group('rowers'))
    await server.answer(mine('rowers'), personas('p2'))
    expect(ids).toMatchObject({ waiting: false, chosen: { key: 'me' } })
  })

  it('shows nobody of one group in another, whichever answers last', async () => {
    show('rowers', group('rowers'))
    show('singers', group('singers'))
    await server.answer(mine('rowers'), personas('p1'))
    expect(keys()).toEqual(['me'])
    await server.answer(mine('singers'), personas('s1'))
    expect(keys()).toEqual(['me', 's1'])
    show('rowers', group('rowers'))
    expect(keys()).toEqual(['me'])
  })

  it('writes as the one chosen, and remembers it for the group', async () => {
    show('rowers', group('rowers'))
    await server.answer(mine('rowers'), personas('p1', 'p2'))
    act(() => ids.choose('p2'))
    expect(ids.chosen.key).toBe('p2')
    act(() => root.render(null))
    show('rowers', group('rowers'))
    expect(ids).toMatchObject({ waiting: true, chosen: { key: 'me' } })
    await server.answer(mine('rowers'), personas('p1', 'p2'))
    expect(ids).toMatchObject({ waiting: false, chosen: { key: 'p2' } })
  })
})
