import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { api } from '../lib/api'
import { joinGroup, leaveGroup } from '../lib/groups'
import type { GroupSummary, Membership } from '../lib/views'
import { GroupsPage } from './GroupsPage'

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: vi.fn(),
}))
vi.mock('../lib/groups', async (original) => ({
  ...(await original<typeof import('../lib/groups')>()),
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
    counts: { members: 3 },
    membership,
    ...fields,
  }
}

/** What the mocked API answers, by path. */
let answers: Record<string, unknown>
const page = (items: GroupSummary[]) => ({ items, nextCursor: null })

let container: HTMLDivElement
let root: Root

async function render(entry: string) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        createElement(Routes, null, createElement(Route, { path: 'groups', element: createElement(GroupsPage) })),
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
    '/groups/topics?limit=12': { items: [{ topic: 'кіно', groups: 4 }, { topic: 'шиття', groups: 2 }] },
    '/groups/mine?status=active&limit=50': page([
      group('kino', { topics: ['кіно'] }, { role: 'admin', status: 'active' }),
    ]),
    '/groups/mine?status=invited&limit=50': page([group('vyshyvka', { joinPolicy: 'invite' }, { role: 'member', status: 'invited' })]),
    '/groups/mine?status=pending&limit=50': page([]),
  }
  vi.mocked(api).mockReset()
  vi.mocked(api).mockImplementation(async (path: string) => {
    if (path in answers) return answers[path]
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
    await click(button('#шиття'))
    expect(paths()).toContain('/groups?limit=24&topic=%D1%88%D0%B8%D1%82%D1%82%D1%8F')
    expect(button('#шиття').getAttribute('aria-pressed')).toBe('true')
    expect(text()).toContain('Лише за запрошенням')
    expect(button('Вступити')).toBeDefined()
  })
})
