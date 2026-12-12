import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { ApiError } from '../lib/api'
import { MyProfileContext, type MyProfile } from '../lib/myProfile'
import type { PersonResult } from '../lib/search'
import type { ActorSummary } from '../lib/views'
import { SearchPage } from './SearchPage'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** What the fake API answers, by path; anything else is an empty page. */
const answers = new Map<string, unknown>()
const calls: string[] = []

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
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

  it('says when nothing is found', async () => {
    await open('/search?q=кіноклуб')
    expect(text()).toContain('За «кіноклуб» нічого немає')
  })

  it('looks up a full address on its server', async () => {
    answers.set('/search/address', person(actor('myroslava', 'hromada.example', 'Мирослава')))
    await open('/search?q=@myroslava@hromada.example')
    expect(calls).toEqual(['/search/address?address=%40myroslava%40hromada.example'])
    expect(text()).toContain('За адресою')
    expect(text()).toContain('Знайдено на hromada.example')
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
})
