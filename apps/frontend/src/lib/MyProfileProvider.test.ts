import type { ProfileView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { askedServer, type AskedServer } from '../test/askedServer'
import { ApiError } from './api'
import { type MyProfileStore, type PictureFiles, useMyProfile } from './myProfile'
import { MyProfileProvider } from './MyProfileProvider'

let server: AskedServer
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))
vi.mock('./media', () => ({ uploadImage: vi.fn(async (kind: string) => `new-${kind}`) }))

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

describe('MyProfileProvider', () => {
  let root: Root
  let page: HTMLElement
  let store: MyProfileStore | null

  function Probe() {
    store = useMyProfile()
    return null
  }

  const open = () => act(() => root.render(createElement(MyProfileProvider, null, createElement(Probe))))
  async function loaded() {
    open()
    await server.answer(ME, view())
    await server.answer(SETTINGS, settings)
    server.asked.length = 0
  }

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    server = askedServer()
    store = null
    page = document.createElement('div')
    root = createRoot(page)
  })

  afterEach(() => act(() => root.unmount()))

  it('reads the profile and its settings once each, then shows the app', async () => {
    open()
    expect(store).toBeNull()
    await server.answer(ME, view())
    expect(store).toBeNull()
    await server.answer(SETTINGS, settings)
    expect(store!.profile).toMatchObject({ username: 'olena', displayName: 'Олена', wallPolicy: 'signed_in' })
    expect(server.asked).toEqual([`GET ${ME}`, `GET ${SETTINGS}`])
  })

  it('says why it couldn’t read them, and reads both again on request', async () => {
    open()
    await server.answer(ME, view())
    await server.fail(SETTINGS, new ApiError(0, 'NETWORK_ERROR', 'No connection'))
    expect(store).toBeNull()
    expect(page.textContent).toContain('No connection')
    act(() => page.querySelector('button')!.click())
    expect(page.textContent).not.toContain('No connection')
    await server.answer(ME, view())
    await server.answer(SETTINGS, settings)
    expect(store!.profile.username).toBe('olena')
    expect(server.asked).toHaveLength(4)
  })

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
