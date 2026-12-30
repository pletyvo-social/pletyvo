import { ApiError } from '@pletyvo/api-client/api'
import type { ProfileView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import type { MyProfileStore, PictureFiles } from './myProfile'
import { useProfileStore } from './profileStore'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))
vi.mock('@pletyvo/api-client/media', () => ({ uploadImage: vi.fn(async (kind: string) => `new-${kind}`) }))

const ME = '/profiles/me'
const SETTINGS = '/profiles/me/settings'

const view = (change: Partial<ProfileView> = {}) =>
  ({
    username: 'olena',
    handle: '@olena@pletyvo.test',
    displayName: 'Олена',
    verified: false,
    links: [],
    appearance: { accent: 'sand', coverPattern: 'weave', layout: { sections: ['about', 'wall'] } },
    ...change,
  }) as unknown as ProfileView
const settings = { profileVisibility: 'everyone', wallPolicy: 'signed_in' }

describe('useProfileStore', () => {
  let root: Root
  let store: MyProfileStore | null

  function Probe() {
    store = useProfileStore().store
    return null
  }

  const open = () => act(() => root.render(createElement(Probe)))
  async function loaded() {
    open()
    await server.answer(ME, view())
    await server.answer(SETTINGS, settings)
    server.asked.length = 0
  }

  beforeEach(() => {
    server = askedServer()
    store = null
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('sends only what changed, and shows what the server made of it', async () => {
    await loaded()
    let saved = false
    act(() => void store!.save({ ...store!.profile, displayName: '', wallPolicy: 'nobody_else' }, {}).then(() => (saved = true)))
    await act(async () => {})
    expect(server.asked).toEqual([`PATCH ${ME} {"displayName":null}`, `PATCH ${SETTINGS} {"wallPolicy":"nobody_else"}`])
    await server.answer(`PATCH ${ME}`, view({ displayName: null }))
    await server.answer(`PATCH ${SETTINGS}`, { ...settings, wallPolicy: 'nobody_else' })
    expect(saved).toBe(true)
    expect(store!.profile).toMatchObject({ displayName: '', wallPolicy: 'nobody_else' })
  })

  it('keeps the part the server took when the other failed, and sends only the rest again', async () => {
    await loaded()
    const lost = new ApiError(0, 'NETWORK_ERROR', 'No connection')
    const next = { ...store!.profile, displayName: 'Леся', avatarUrl: 'blob:picture', wallPolicy: 'nobody_else' as const }
    const files: PictureFiles = { avatar: new File(['x'], 'a.png') }
    let error: unknown
    act(() => void store!.save(next, files).catch((reason: unknown) => (error = reason)))
    await act(async () => {})
    expect(server.asked).toEqual([
      `PATCH ${ME} {"displayName":"Леся","avatarMediaId":"new-avatar"}`,
      `PATCH ${SETTINGS} {"wallPolicy":"nobody_else"}`,
    ])
    const avatar = { url: 'https://pletyvo.test/a.webp' }
    const appearance = { ...view().appearance, avatar }
    await server.answer(`PATCH ${ME}`, view({ displayName: 'Леся', appearance } as Partial<ProfileView>))
    await server.fail(`PATCH ${SETTINGS}`, lost)
    expect(error).toBe(lost)
    expect(store!.profile).toMatchObject({ displayName: 'Леся', avatarUrl: avatar.url, wallPolicy: 'signed_in' })
    expect(files).toEqual({})

    server.asked.length = 0
    act(() => void store!.save({ ...next, avatarUrl: avatar.url }, files))
    await act(async () => {})
    expect(server.asked).toEqual([`PATCH ${SETTINGS} {"wallPolicy":"nobody_else"}`])
  })
})
