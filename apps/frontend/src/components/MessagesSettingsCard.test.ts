import { clearSession } from '@pletyvo/api-client/session'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import { askedServer, type AskedServer } from '@pletyvo/core/test/askedServer'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { MessagesSettingsCard } from './MessagesSettingsCard'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))
// Whether messages are on has its own tests; the people blocked are listed either way.
vi.mock('@pletyvo/core/e2ee/account', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/e2ee/account')>()),
  useE2ee: () => ({ status: 'off' }),
}))

const store = { profile: { username: 'serhii', handle: '@serhii@pletyvo.test', displayName: '' }, save: vi.fn() } as unknown as MyProfileStore
const blocked = (...names: string[]) =>
  names.map((name) => ({
    actor: { id: `id-${name}`, type: 'person', username: name, handle: `@${name}@pletyvo.test`, displayName: name, url: '', avatar: null, persona: null },
    createdAt: '2026-12-12T10:00:00.000Z',
  }))
const BLOCKS = '/blocks?limit=20'

describe('the people blocked, in the settings of messages', () => {
  let root: Root
  let host: HTMLElement

  const names = () => [...host.querySelectorAll('li b')].map((name) => name.textContent)
  const button = (label: string, at = 0) => [...host.querySelectorAll('button')].filter((one) => one.textContent === label)[at]
  const press = (label: string, at = 0) => act(async () => (button(label, at) ?? expect.fail(`no button "${label}"`)).click())

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    clearSession()
    server = askedServer()
    host = document.createElement('div')
    root = createRoot(host)
    act(() =>
      root.render(createElement(MyProfileContext, { value: store }, createElement(MemoryRouter, null, createElement(MessagesSettingsCard)))),
    )
  })
  afterEach(() => act(() => root.unmount()))

  it('are listed a page at a time, and one goes when unblocked', async () => {
    expect(host.textContent).toContain('Loading')
    await server.answer(BLOCKS, { items: blocked('olena', 'taras'), nextCursor: 'b1' })
    expect(names()).toEqual(['olena', 'taras'])
    await press('Show more')
    await server.answer(`${BLOCKS}&cursor=b1`, { items: blocked('lesia'), nextCursor: null })
    expect(names()).toEqual(['olena', 'taras', 'lesia'])
    expect(button('Show more')).toBeUndefined()

    await press('Unblock', 1)
    expect(names()).toEqual(['olena', 'taras', 'lesia'])
    await server.answer('DELETE /blocks/%40taras%40pletyvo.test', undefined)
    expect(names()).toEqual(['olena', 'lesia'])
    expect(server.asked).toHaveLength(3)
  })

  it('stay listed, with the reason, when one couldn’t be unblocked', async () => {
    await server.answer(BLOCKS, { items: blocked('olena'), nextCursor: null })
    await press('Unblock')
    await server.fail('DELETE /blocks/%40olena%40pletyvo.test', new Error('lost'))
    expect(names()).toEqual(['olena'])
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('can be asked for again after a failure, and may be none', async () => {
    await server.fail(BLOCKS, new Error('lost'))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    await press('Try again')
    await server.answer(BLOCKS, { items: [], nextCursor: null })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(names()).toEqual([])
  })
})
