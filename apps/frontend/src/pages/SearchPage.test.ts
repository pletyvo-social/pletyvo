import { api, ApiError } from '@pletyvo/api-client/api'
import { MyProfileContext, type MyProfile } from '@pletyvo/core/myProfile'
import type { ActorSummary, PersonResult } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { SearchPage } from './SearchPage'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** What the fake API answers, by path; anything else is an empty page. */
const answers = new Map<string, unknown>()
const calls: string[] = []

/** Posts deleted through the page. */
const deleted: string[] = []

vi.mock('@pletyvo/core/posts', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/posts')>()),
  deletePost: vi.fn(async (post: { id: string }) => {
    deleted.push(post.id)
  }),
}))

// Posts as a plain list with a delete button each; PostCard has its own tests.
vi.mock('../components/PostList', () => ({
  PostList: ({ posts, onDelete }: { posts: { id: string }[]; onDelete: (post: { id: string }) => Promise<void> }) =>
    createElement(
      'ul',
      { 'data-testid': 'posts' },
      posts.map((post) =>
        createElement('li', { key: post.id }, createElement('button', { onClick: () => void onDelete(post) }, `delete ${post.id}`)),
      ),
    ),
}))

vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: vi.fn(async (path: string) => {
    calls.push(path)
    const answer = [...answers].find(([prefix]) => path.startsWith(prefix))?.[1]
    if (answer instanceof Error) throw answer
    return answer ?? { items: [], nextCursor: null }
  }),
}))

const me = {
  username: 'serhii',
  handle: '@serhii@pletyvo.test',
  displayName: 'Сергій',
} as MyProfile

const actor = (username: string, server = 'pletyvo.test', displayName: string | null = null): ActorSummary => ({
  id: `id-${username}-${server}`,
  type: 'person',
  username,
  handle: `@${username}@${server}`,
  displayName,
  verified: false,
  url: `https://${server}/users/${username}`,
  avatar: null,
  persona: null,
})

const person = (summary: ActorSummary, extra: Partial<PersonResult> = {}): PersonResult => ({
  actor: summary,
  friendship: 'none',
  local: summary.handle?.endsWith('@pletyvo.test') ?? false,
  self: false,
  ...extra,
})

describe('SearchPage', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    await i18n.changeLanguage('uk')
    answers.clear()
    calls.length = 0
    deleted.length = 0
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
  })

  /** Renders the page anew at `url`. */
  async function open(url: string) {
    act(() => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: [url] },
          createElement(MyProfileContext.Provider, { value: { profile: me, save: async () => {} } }, createElement(SearchPage)),
        ),
      )
    })
  }
  const text = () => host.textContent ?? ''
  const field = () => host.querySelector<HTMLInputElement>('input[type="search"]')!
  const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!

  /** Types `value` into the field, as a person would, then waits `pauseMs`. */
  async function type(value: string, pauseMs = 0) {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field(), value)
      field().dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, pauseMs))
    })
  }

  it('asks what to look for, with nothing typed', async () => {
    await open('/search')
    expect(text()).toContain('Що шукаємо?')
    expect(calls).toEqual([])
    expect(document.activeElement).toBe(host.querySelector('input[type="search"]'))
  })

  it('shows a few people, groups and posts, with the next step for each person', async () => {
    answers.set('/search/people?q=%D0%BE%D0%BB%D0%B5%D0%BD', {
      items: [
        person(actor('olena', 'pletyvo.test', 'Олена Ткачук')),
        person(actor('olena', 'hromada.example', 'Олена Мельник')),
        person(actor('serhii', 'pletyvo.test', 'Сергій'), { self: true }),
      ],
      nextCursor: 'more',
    })
    answers.set('/groups?query=', {
      items: [
        {
          slug: 'olena_books',
          handle: '@olena_books@pletyvo.test',
          name: 'Книжковий клуб Олени',
          description: null,
          joinPolicy: 'open',
          avatar: null,
          persona: null,
          counts: { members: 24 },
          membership: null,
        },
      ],
      nextCursor: null,
    })
    await open('/search?q=олен')

    expect(calls).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\/search\/people\?q=.*&limit=3$/),
        expect.stringMatching(/^\/groups\?query=.*&limit=3$/),
        expect.stringMatching(/^\/search\/posts\?q=.*&limit=3$/),
      ]),
    )
    expect(text()).toContain('Олена Ткачук')
    expect(text()).toContain('Додати в друзі')
    // Someone on another server: their server, and a link there.
    expect(text()).toContain('hromada.example')
    expect(host.querySelector('a[href="https://hromada.example/users/olena"]')).not.toBeNull()
    expect(text()).toContain('Це ви')
    expect(text()).toContain('Усі люди')
    expect(text()).toContain('Книжковий клуб Олени')
    // No posts: no posts heading.
    expect(host.querySelector('#search-posts-title')).toBeNull()
  })

  it('offers a person on another server a friend request, and their server; a group there only its server', async () => {
    const bob = actor('bob', 'b.localhost:3102', 'Bob')
    answers.set('/search/people?q=bob', {
      items: [person(bob), person({ ...actor('bobs_band', 'b.localhost:3102', 'Bob’s band'), type: 'group' })],
      nextCursor: null,
    })
    answers.set('/friends/requests', { actor: bob, friendship: 'requested', since: '2026-12-13T00:00:00.000Z', mutualFriends: 0, message: null })
    await open('/search?q=bob&tab=people')

    const [bobRow, bandRow] = [...host.querySelectorAll('li')]
    // His name opens his page in the app, by his address; the group's, its own server's page.
    const bobName = [...bobRow.querySelectorAll('a')].find((a) => a.textContent === 'Bob')!
    expect(bobName.getAttribute('href')).toBe('/u/@bob@b.localhost:3102')
    expect(bobName.target).toBe('')
    const bandName = [...bandRow.querySelectorAll('a')].find((a) => a.textContent === 'Bob’s band')!
    expect(bandName.getAttribute('href')).toBe('https://b.localhost:3102/users/bobs_band')
    expect(bandName.target).toBe('_blank')
    expect(bobRow.querySelector('button')?.textContent).toBe('Додати в друзі')
    const bobServer = [...bobRow.querySelectorAll('a')].find((a) => a.textContent === 'Відкрити на b.localhost:3102')
    expect(bobServer?.href).toBe('https://b.localhost:3102/users/bob')
    expect(bobServer?.target).toBe('_blank')
    expect(bandRow.querySelector('button')).toBeNull()
    expect(bandRow.textContent).toContain('Відкрити на b.localhost:3102')

    // Asked of their server by their full address.
    await act(async () => bobRow.querySelector('button')!.click())
    expect(vi.mocked(api)).toHaveBeenCalledWith('/friends/requests', { method: 'POST', body: { address: '@bob@b.localhost:3102' } })
    expect(bobRow.textContent).toContain('Заявку надіслано')
  })

  it('says when nothing is found', async () => {
    await open('/search?q=кіноклуб')
    expect(text()).toContain('За «кіноклуб» нічого немає')
  })

  it('looks up a full address on its server', async () => {
    answers.set('/search/address', person(actor('myroslava', 'hromada.example', 'Мирослава')))
    await open('/search?q=@myroslava@hromada.example')
    expect(calls).toEqual(['/search/address?address=%40myroslava%40hromada.example'])
    expect(text()).toContain('За адресою')
    expect(text()).toContain('Знайдено на hromada.example.')
    // Their page opens here, asked of their server through this one.
    expect(text()).not.toContain('Сторінка відкриється на тому сервері')
    const name = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Мирослава')!
    expect(name.getAttribute('href')).toBe('/u/@myroslava@hromada.example')
    expect(name.target).toBe('')
  })

  it('tells a missing person from a silent server, and offers to try the server again', async () => {
    answers.set('/search/address', new ApiError(404, 'ACTOR_NOT_FOUND', 'Nobody'))
    await open('/search?q=@olenka@hromada.example')
    expect(text()).toContain('На hromada.example немає @olenka. Перевірте ім\'я.')
    expect(text()).not.toContain('Спробувати ще раз')

    answers.set('/search/address', new ApiError(502, 'SERVER_UNREACHABLE', 'Silent'))
    await open('/search?q=@olenka@kvitka.example')
    expect(text()).toContain('kvitka.example не відповідає')
    expect(text()).toContain('Спробувати ще раз')
  })

  it('waits for Enter before asking another server', async () => {
    answers.set('/search/address', person(actor('olena', 'hromada.example')))
    await open('/search')
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, '@olena@hromada.example')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 500))
    })
    expect(calls).toEqual([])
    expect(text()).toContain('Натисніть Enter, щоб знайти @olena@hromada.example.')

    await act(async () => {
      input.form!.requestSubmit()
    })
    expect(calls).toEqual(['/search/address?address=%40olena%40hromada.example'])
  })

  it('keeps the found address while its text is edited, without asking again', async () => {
    answers.set('/search/address', person(actor('olena', 'hromada.example')))
    await open('/search?q=@olena@hromada.example')
    await type('@olena@hromada.examplex')
    expect(text()).toContain('Натисніть Enter, щоб знайти @olena@hromada.examplex.')
    expect(text()).toContain('Знайдено на hromada.example')
    await type('@olena@hromada.example')
    expect(calls).toEqual(['/search/address?address=%40olena%40hromada.example'])
  })

  it('keeps a space typed before a pause', async () => {
    await open('/search')
    await type('кіно ', 500)
    expect(calls.length).toBeGreaterThan(0)
    expect(field().value).toBe('кіно ')
  })

  it('removes a deleted post from the All tab without reloading it', async () => {
    answers.set('/search/posts?q=kino&limit=3', { items: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }], nextCursor: 'c3' })
    await open('/search?q=kino')
    await act(async () => button('delete p2').click())
    expect(deleted).toEqual(['p2'])
    const shown = [...host.querySelectorAll('[data-testid="posts"] li')].map((li) => li.textContent)
    expect(shown).toEqual(['delete p1', 'delete p3'])
    expect(calls.filter((path) => path.startsWith('/search/posts'))).toEqual(['/search/posts?q=kino&limit=3'])
  })

  it('removes a deleted post without reloading the posts shown', async () => {
    // The next page first: the fake API answers the first path that matches.
    answers.set('/search/posts?q=kino&limit=20&cursor=c1', { items: [{ id: 'p3' }], nextCursor: null })
    answers.set('/search/posts?q=kino&limit=20', { items: [{ id: 'p1' }, { id: 'p2' }], nextCursor: 'c1' })
    await open('/search?q=kino&tab=posts')
    await act(async () => button('Показати ще').click())
    await act(async () => button('delete p1').click())
    expect(deleted).toEqual(['p1'])
    const shown = [...host.querySelectorAll('[data-testid="posts"] li')].map((li) => li.textContent)
    expect(shown).toEqual(['delete p2', 'delete p3'])
    expect(calls.filter((path) => path.startsWith('/search/posts'))).toEqual([
      '/search/posts?q=kino&limit=20',
      '/search/posts?q=kino&limit=20&cursor=c1',
    ])
  })
})
