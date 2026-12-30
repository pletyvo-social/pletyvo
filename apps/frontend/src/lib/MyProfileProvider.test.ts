import { ApiError } from '@pletyvo/api-client/api'
import { type MyProfileStore, useMyProfile } from '@pletyvo/core/myProfile'
import { askedServer, type AskedServer } from '@pletyvo/core/test/askedServer'
import type { ProfileView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { MyProfileProvider } from './MyProfileProvider'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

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
})
