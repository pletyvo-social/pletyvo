import { api, ApiError } from '@pletyvo/api-client/api'
import { joinGroup, leaveGroup } from '@pletyvo/core/groups'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import type { GroupSummary, Membership } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { GroupsPage } from './GroupsPage'

vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: vi.fn(),
}))
vi.mock('@pletyvo/core/groups', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/groups')>()),
  joinGroup: vi.fn(),
  leaveGroup: vi.fn(),
}))

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function group(slug: string, fields: Partial<GroupSummary> = {}, membership: Membership | null = null): GroupSummary {
  return {
    slug,
    handle: `@${slug}@pletyvo.net.ua`,
    name: `Група ${slug}`,
    description: null,
    topics: [],
    joinPolicy: 'open',
    avatar: null,
    accent: 'sand',
    coverPattern: 'weave',
    cover: null,
    counts: { members: 3 },
    membership,
    ...fields,
  }
}

/** What the mocked API answers, by path. */
let answers: Record<string, unknown>
const page = (items: GroupSummary[]) => ({ items, nextCursor: null })

/** Olena, signed in on pletyvo.net.ua. */
const store = { profile: { username: 'olena', handle: '@olena@pletyvo.net.ua' }, save: vi.fn() } as unknown as MyProfileStore

let container: HTMLDivElement
let root: Root

async function render(entry: string) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(
        MyProfileContext,
        { value: store },
        createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          createElement(Routes, null, createElement(Route, { path: 'groups', element: createElement(GroupsPage) })),
        ),
      ),
    ),
  )
}

const text = () => container.textContent ?? ''
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement
const paths = () => vi.mocked(api).mock.calls.map(([path]) => path)

async function click(target: HTMLElement) {
  await act(async () => {
    target.click()
  })
}

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  answers = {
    // Beside /groups/:slug it would shadow a group called `topics`.
    '/group-topics?limit=12': { items: [{ topic: 'кіно', groups: 4 }, { topic: 'шиття', groups: 2 }] },
    '/groups/mine?status=active&limit=50': page([
      group('kino', { topics: ['кіно'] }, { role: 'admin', status: 'active' }),
    ]),
    '/groups/mine?status=invited&limit=50': page([group('vyshyvka', { joinPolicy: 'invite' }, { role: 'member', status: 'invited' })]),
    '/groups/mine?status=pending&limit=50': page([]),
  }
  vi.mocked(api).mockReset()
  vi.mocked(api).mockImplementation(async (path: string) => {
    if (path in answers) {
      const answer = answers[path]
      if (answer instanceof Error) throw answer
      return answer
    }
    if (path.startsWith('/groups?')) return page([group('found'), group('closed', { joinPolicy: 'invite' })])
    throw new Error(`unexpected ${path}`)
  })
  vi.mocked(joinGroup).mockReset()
  vi.mocked(leaveGroup).mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('GroupsPage: my groups', () => {
  it('shows invitations above the groups, with the role of the user', async () => {
    await render('/groups')
    expect(text()).toContain('Вас запросили')
    expect(text()).toContain('Група vyshyvka')
    expect(text()).toContain('адмін')
    expect(text().indexOf('Група vyshyvka')).toBeLessThan(text().indexOf('Група kino'))
  })

  it('accepts an invitation and reads the lists again', async () => {
    vi.mocked(joinGroup).mockResolvedValue({ role: 'member', status: 'active' })
    await render('/groups')
    const before = paths().length
    await click(button('Прийняти'))
    expect(joinGroup).toHaveBeenCalledWith('vyshyvka')
    expect(paths().slice(before)).toEqual(
      expect.arrayContaining([
        '/groups/mine?status=active&limit=50',
        '/groups/mine?status=invited&limit=50',
        '/groups/mine?status=pending&limit=50',
      ]),
    )
  })

  it('turns down an invitation as one, so a changed membership is not left', async () => {
    vi.mocked(leaveGroup).mockResolvedValue()
    await render('/groups')
    await click(button('Відхилити'))
    expect(leaveGroup).toHaveBeenCalledWith('vyshyvka', 'invited')
  })
})

describe('GroupsPage: lists that fail', () => {
  it('shows a failed invitations list with its own retry, next to the groups', async () => {
    answers['/groups/mine?status=invited&limit=50'] = new ApiError(500, 'INTERNAL', 'Invitations are down.')
    await render('/groups')
    expect(text()).toContain('Invitations are down.')
    expect(text()).toContain('Група kino')
    answers['/groups/mine?status=invited&limit=50'] = page([group('vyshyvka', {}, { role: 'member', status: 'invited' })])
    await click(button('Спробувати ще раз'))
    expect(text()).not.toContain('Invitations are down.')
    expect(text()).toContain('Група vyshyvka')
  })
})

describe('GroupsPage: a list that fails or has more', () => {
  it('keeps the invitations usable when the groups list fails, and retries it on its own', async () => {
    answers['/groups/mine?status=active&limit=50'] = new ApiError(500, 'INTERNAL', 'Groups are down.')
    vi.mocked(joinGroup).mockResolvedValue({ role: 'member', status: 'active' })
    await render('/groups')
    expect(text()).toContain('Groups are down.')
    expect(text()).toContain('Група vyshyvka')
    await click(button('Прийняти'))
    expect(joinGroup).toHaveBeenCalledWith('vyshyvka')
    answers['/groups/mine?status=active&limit=50'] = page([group('kino', {}, { role: 'admin', status: 'active' })])
    await click(button('Спробувати ще раз'))
    expect(text()).not.toContain('Groups are down.')
    expect(text()).toContain('Група kino')
  })

  it('pages the invitations with their own cursor, and leaves the other lists alone', async () => {
    answers['/groups/mine?status=invited&limit=50'] = {
      items: [group('vyshyvka', {}, { role: 'member', status: 'invited' })],
      nextCursor: 'c1',
    }
    answers['/groups/mine?status=invited&limit=50&cursor=c1'] = page([
      group('starshyi', {}, { role: 'member', status: 'invited' }),
    ])
    await render('/groups')
    expect(text()).not.toContain('Група starshyi')
    await click(button('Показати ще'))
    expect(text()).toContain('Група starshyi')
    expect(paths()).toContain('/groups/mine?status=invited&limit=50&cursor=c1')
    expect(paths().filter((path) => String(path).includes('cursor=c1'))).toHaveLength(1)
    expect(button('Показати ще')).toBeUndefined()
  })
})

describe('GroupsPage: the next page', () => {
  const next = '/groups?limit=24&cursor=c1'

  beforeEach(() => {
    answers['/groups?limit=24'] = { items: [group('a1')], nextCursor: 'c1' }
  })

  it('is asked for once while it loads, says why it failed, and is asked for again', async () => {
    let fail!: (error: Error) => void
    answers[next] = new Promise((_, reject) => (fail = reject))
    await render('/groups?tab=find')
    await click(button('Показати ще'))
    await click(button('Показати ще'))
    expect(button('Показати ще').disabled).toBe(true)
    await act(async () => fail(new ApiError(500, 'INTERNAL_SERVER_ERROR', 'Спробуйте пізніше')))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Спробуйте пізніше')
    expect(text()).toContain('Група a1')

    answers[next] = page([group('a2')])
    await click(button('Показати ще'))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(text()).toContain('Група a2')
    expect(paths().filter((path) => path === next)).toHaveLength(2)
  })

  it('is dropped when another topic was picked meanwhile', async () => {
    let come!: (late: unknown) => void
    answers[next] = new Promise((resolve) => (come = resolve))
    answers['/groups?limit=24&topic=%D0%BA%D1%96%D0%BD%D0%BE'] = { items: [group('k1')], nextCursor: 'k' }
    await render('/groups?tab=find')
    await click(button('Показати ще'))
    await click(button('#кіно'))
    await act(async () => come(page([group('a2')])))
    expect(text()).toContain('Група k1')
    expect(text()).not.toContain('Група a2')
    expect(button('Показати ще').disabled).toBe(false)
  })
})

describe('GroupsPage: a card whose membership changed', () => {
  it('reads the membership again, so a cancelled request is not offered after an approval', async () => {
    answers['/groups?limit=24'] = page([group('found', { joinPolicy: 'request' }, { role: 'member', status: 'pending' })])
    answers['/groups/found'] = {
      ...group('found', {}, { role: 'member', status: 'active' }),
      appearance: { accent: 'sand', coverPattern: 'weave', avatar: null, cover: null },
    }
    vi.mocked(leaveGroup).mockRejectedValue(new ApiError(409, 'MEMBERSHIP_CHANGED', 'Your membership has changed.'))
    await render('/groups?tab=find')
    await click(button('Скасувати запит'))
    expect(leaveGroup).toHaveBeenCalledWith('found', 'pending')
    expect(paths()).toContain('/groups/found')
    expect(button('Скасувати запит')).toBeUndefined()
    expect(text()).toContain('Ви в групі')
  })

  it('shows the group as it is now, and no longer asks to reload, once it read it again', async () => {
    answers['/groups?limit=24'] = page([group('found', { joinPolicy: 'request' }, { role: 'member', status: 'pending' })])
    answers['/groups/found'] = {
      ...group('found', { counts: { members: 5 }, name: 'Нова назва' }, { role: 'member', status: 'active' }),
      appearance: { accent: 'sand', coverPattern: 'weave', avatar: null, cover: null },
    }
    vi.mocked(leaveGroup).mockRejectedValue(new ApiError(409, 'MEMBERSHIP_CHANGED', 'Ваше членство в групі змінилося. Оновіть сторінку.'))
    await render('/groups?tab=find')
    await click(button('Скасувати запит'))
    expect(text()).toContain('Ви в групі')
    expect(text()).toContain('5 учасників')
    expect(text()).toContain('Нова назва')
    expect(text()).not.toContain('Оновіть сторінку')
    expect(text()).toContain('Ваше членство тим часом змінилося')
  })

  it('keeps the error when the group cannot be read again', async () => {
    answers['/groups?limit=24'] = page([group('found', { joinPolicy: 'request' }, { role: 'member', status: 'pending' })])
    answers['/groups/found'] = new ApiError(500, 'INTERNAL', 'Down.')
    vi.mocked(leaveGroup).mockRejectedValue(new ApiError(409, 'MEMBERSHIP_CHANGED', 'Ваше членство в групі змінилося. Оновіть сторінку.'))
    await render('/groups?tab=find')
    await click(button('Скасувати запит'))
    expect(text()).toContain('Оновіть сторінку')
    expect(text()).toContain('Запит надіслано')
  })
})

describe('GroupsPage: finding groups', () => {
  it('searches after a pause in typing, and keeps the spaces being typed', async () => {
    vi.useFakeTimers()
    await render('/groups?tab=find')
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'кіно ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(paths()).not.toContain('/groups?limit=24&query=%D0%BA%D1%96%D0%BD%D0%BE')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(paths()).toContain('/groups?limit=24&query=%D0%BA%D1%96%D0%BD%D0%BE')
    expect(input.value).toBe('кіно ')
    expect(text()).toContain('За запитом «кіно»')
  })

  it('filters by a popular topic, and offers no join to a group by invitation', async () => {
    await render('/groups?tab=find')
    expect(paths()).toContain('/group-topics?limit=12')
    await click(button('#шиття'))
    expect(paths()).toContain('/groups?limit=24&topic=%D1%88%D0%B8%D1%82%D1%82%D1%8F')
    expect(button('#шиття').getAttribute('aria-pressed')).toBe('true')
    expect(text()).toContain('Лише за запрошенням')
    expect(button('Вступити')).toBeDefined()
  })

  it('searches an address on this server by its slug, and any other as typed', async () => {
    await render('/groups?tab=find&q=%40kino%40Pletyvo.net.ua')
    expect(paths()).toContain('/groups?limit=24&query=kino')
    // At once: the address isn't searched as typed first.
    expect(paths().filter((path) => path.startsWith('/groups?'))).toEqual(['/groups?limit=24&query=kino'])
    await act(async () => root.unmount())
    container.remove()
    vi.mocked(api).mockClear()
    await render('/groups?tab=find&q=%40kino%40other.example')
    expect(paths()).toContain('/groups?limit=24&query=%40kino%40other.example')
    expect(paths()).not.toContain('/groups?limit=24&query=kino')
  })

  it('starts over when a filter is picked again, not keeping the pages added before', async () => {
    const all = (items: GroupSummary[], nextCursor: string | null) => ({ items, nextCursor })
    answers['/groups?limit=24'] = all([group('a1')], 'c1')
    answers['/groups?limit=24&cursor=c1'] = all([group('a2')], null)
    await render('/groups?tab=find')
    await click(button('Показати ще'))
    expect(text()).toContain('Група a2')
    answers['/groups?limit=24&topic=%D0%BA%D1%96%D0%BD%D0%BE'] = all([group('k1')], null)
    await click(button('#кіно'))
    expect(text()).toContain('Група k1')
    // Back on the unfiltered list, whose first page has changed meanwhile.
    answers['/groups?limit=24'] = all([group('a0'), group('a1')], 'c9')
    await click(button('#кіно'))
    expect(text()).toContain('Група a0')
    expect(text()).not.toContain('Група a2')
    expect(button('Показати ще')).toBeDefined()
  })
})

describe('GroupsPage: a group of another server', () => {
  it('offers to open a group by the address of another server', async () => {
    await render('/groups?tab=find&q=%40kino%40b.example')
    const link = [...container.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/g/@kino@b.example')
    expect(link?.textContent).toContain('@kino@b.example')
  })

  it('offers nothing to open for an address of this server: it is searched', async () => {
    await render('/groups?tab=find&q=%40kino%40pletyvo.net.ua')
    expect([...container.querySelectorAll('a')].some((a) => a.getAttribute('href')?.startsWith('/g/@'))).toBe(false)
  })

  it('shows a group of another server among mine, opening it here', async () => {
    answers['/groups/mine?status=active&limit=50'] = page([
      group('@kino@b.example', { handle: '@kino@b.example' }, { role: 'member', status: 'active' }),
    ])
    await render('/groups')
    const link = [...container.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/g/@kino@b.example')
    expect(link).toBeDefined()
  })
})
