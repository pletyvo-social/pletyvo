import { ApiError } from '@pletyvo/api-client/api'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import { askedServer, type AskedServer } from '@pletyvo/core/test/askedServer'
import type { MemberView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, type NavigateFunction, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { GroupMembersPage } from './GroupMembersPage'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const me = { profile: { username: 'olena', handle: '@olena@pletyvo.test' }, save: vi.fn() } as unknown as MyProfileStore

const member = (n: number, id = `membership-${n}`) =>
  ({
    id,
    actor: { id: `actor-${n}`, type: 'person', username: `p${n}`, handle: `@p${n}@pletyvo.test`, displayName: `Person ${n}`, url: '', avatar: null },
    role: 'member',
    status: 'active',
    joinedAt: '2026-12-01T12:00:00.000Z',
  }) as unknown as MemberView

const page = (items: MemberView[], nextCursor: string | null = null) => ({ items, nextCursor })
const group = (slug: string) => ({ slug, name: `Group ${slug}`, counts: { members: 3, posts: 0 } })
const list = (slug: string) => `/groups/${slug}/members?status=active&limit=50`

describe('GroupMembersPage', () => {
  let host: HTMLDivElement
  let root: Root
  let go: NavigateFunction

  function Here() {
    go = useNavigate()
    return null
  }

  const names = () => [...host.querySelectorAll('li a:not([title])')].map((link) => link.textContent)
  const more = () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Show more')
  const alert = () => host.querySelector('[role="alert"]')?.textContent

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    server = askedServer()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/g/kino/members'] },
          createElement(
            MyProfileContext.Provider,
            { value: me },
            createElement(Here),
            createElement(Routes, null, createElement(Route, { path: 'g/:slug/members', element: createElement(GroupMembersPage) })),
          ),
        ),
      ),
    )
    await server.answer('/groups/kino', group('kino'))
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('shows the members a page at a time, asks for each page once, and shows nobody twice', async () => {
    await server.answer(list('kino'), page([member(1), member(2)], 'c 1'))
    act(() => more()!.click())
    expect(more()!.disabled).toBe(true)
    act(() => more()!.click())
    // Left and joined again between the pages.
    await server.answer(`${list('kino')}&cursor=c%201`, page([member(2, 'membership-2-again'), member(3)]))
    expect(names()).toEqual(['Person 1', 'Person 2', 'Person 3'])
    expect(more()).toBeUndefined()
    expect(server.asked).toEqual(['GET /groups/kino', `GET ${list('kino')}`, `GET ${list('kino')}&cursor=c%201`])
  })

  it('says why a page failed, and asks for it again', async () => {
    await server.answer(list('kino'), page([member(1)], 'c1'))
    act(() => more()!.click())
    await server.fail(`${list('kino')}&cursor=c1`, new ApiError(500, 'INTERNAL_SERVER_ERROR', 'Try later'))
    expect(alert()).toBe('Try later')
    expect(names()).toEqual(['Person 1'])
    act(() => more()!.click())
    expect(alert()).toBeUndefined()
    await server.answer(`${list('kino')}&cursor=c1`, page([member(2)]))
    expect(names()).toEqual(['Person 1', 'Person 2'])
  })

  it('shows only its own members after going to another group', async () => {
    await server.answer(list('kino'), page([member(1)], 'c1'))
    act(() => more()!.click())
    await server.answer(`${list('kino')}&cursor=c1`, page([member(2)]))
    await act(async () => void go('/g/teatr/members'))
    await server.answer('/groups/teatr', group('teatr'))
    await server.answer(list('teatr'), page([member(7)], 't1'))
    expect(names()).toEqual(['Person 7'])
    expect(more()).toBeDefined()
  })

  it('says so when the group hides its members', async () => {
    await server.fail(list('kino'), new ApiError(403, 'MEMBERS_HIDDEN', 'Hidden'))
    expect(host.textContent).toContain(i18n.t('group.membersHidden'))
    expect(more()).toBeUndefined()
  })
})
