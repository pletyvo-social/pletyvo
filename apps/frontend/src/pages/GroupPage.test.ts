import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { api, ApiError } from '../lib/api'
import { MyProfileContext, type MyProfileStore } from '../lib/myProfile'
import type { GroupView, MemberView, Membership } from '../lib/views'
import { updateGroup } from '../lib/groups'
import { uploadImage } from '../lib/media'
import { rememberIdentity } from '../lib/personas'
import { GroupMembersPage } from './GroupMembersPage'
import { GroupPage } from './GroupPage'
import { GroupSettingsPage } from './GroupSettingsPage'

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: vi.fn(),
}))
vi.mock('../lib/groups', async (original) => ({
  ...(await original<typeof import('../lib/groups')>()),
  updateGroup: vi.fn(),
}))
vi.mock('../lib/media', () => ({ uploadImage: vi.fn() }))

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const store = { profile: { username: 'olena', handle: '@olena@pletyvo.net.ua', displayName: '' }, save: vi.fn() } as unknown as MyProfileStore

function groupView(
  joinPolicy: GroupView['joinPolicy'],
  membership: Pick<Membership, 'role' | 'status'> | null,
  fields: Partial<GroupView> = {},
): GroupView {
  const member = membership?.status === 'active'
  const admin = member && (membership.role === 'admin' || membership.role === 'owner')
  return {
    id: 'g-kino',
    url: 'https://pletyvo.net.ua/groups/kino',
    slug: 'kino',
    handle: '@kino@pletyvo.net.ua',
    name: 'Кіноклуб',
    description: null,
    rules: null,
    topics: [],
    joinPolicy,
    postPolicy: 'members',
    personasAllowed: true,
    membersWriteAsGroup: false,
    membersHidden: false,
    appearance: { accent: 'sand', coverPattern: 'weave', avatar: null, cover: null },
    counts: { members: 2, posts: 0 },
    membership,
    permissions: { edit: admin, post: member, writeAsGroup: admin, moderate: admin, seeMembers: true },
    createdAt: '2026-12-01T10:00:00.000Z',
    ...fields,
  }
}

function member(n: number, role: MemberView['role'] = 'member'): MemberView {
  return {
    actor: {
      id: `actor-${n}`,
      type: 'person',
      username: `person${n}`,
      handle: `@person${n}@pletyvo.net.ua`,
      displayName: `Людина ${n}`,
      verified: false,
      url: `https://pletyvo.net.ua/u/person${n}`,
      avatar: null,
      persona: null,
    },
    role,
    status: 'active',
    joinedAt: '2026-12-02T10:00:00.000Z',
  }
}

let view: GroupView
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
          createElement(
            Routes,
            null,
            createElement(Route, { path: 'g/:slug', element: createElement(GroupPage) }),
            createElement(Route, { path: 'g/:slug/members', element: createElement(GroupMembersPage) }),
            createElement(Route, { path: 'g/:slug/settings', element: createElement(GroupSettingsPage) }),
            createElement(Route, {
              path: 'g/:slug/settings/members',
              element: createElement(GroupSettingsPage, { tab: 'members' }),
            }),
          ),
        ),
      ),
    ),
  )
}

const text = () => container.textContent ?? ''
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined
const calls = () => vi.mocked(api).mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path}`)

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  view = groupView('open', null)
  vi.mocked(updateGroup).mockReset()
  vi.mocked(uploadImage).mockReset()
  vi.mocked(api).mockReset()
  vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === 'POST') return path.includes('/join') ? { role: 'member', status: 'active' } : undefined
    if (path === '/groups/kino') return view
    if (path.startsWith('/groups/kino/members')) {
      return path.includes('cursor=')
        ? { items: [member(3)], nextCursor: null }
        : { items: [member(1, 'owner'), member(2)], nextCursor: 'next' }
    }
    if (path.startsWith('/walls/kino/posts')) return { items: [], nextCursor: null }
    throw new Error(`unexpected ${path}`)
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('GroupPage: where the user stands', () => {
  it('offers to accept or decline an invitation, and declines it as an invitation', async () => {
    view = groupView('invite', { role: 'member', status: 'invited' })
    await render('/g/kino')
    expect(button('Прийняти запрошення')).toBeDefined()
    expect(text()).toContain('Закрита група')
    expect(text()).toContain('Вас запросили до цієї групи.')
    await act(async () => button('Відхилити')!.click())
    expect(calls()).toContain('POST /groups/kino/leave?expect=invited')
  })

  it('explains a group by invitation, and offers no button to join it', async () => {
    view = groupView('invite', null)
    await render('/g/kino')
    expect(text()).toContain('Сюди вступають лише за запрошенням')
    expect(button('Вступити')).toBeUndefined()
    expect(button('Попросити вступ')).toBeUndefined()
  })

  it('offers no way in to someone kept out', async () => {
    view = groupView('request', { role: 'member', status: 'banned' })
    await render('/g/kino')
    expect(text()).toContain('Вам закрито вступ до цієї групи.')
    expect(button('Попросити вступ')).toBeUndefined()
  })

  it('shows when the group was made, and links to all its members', async () => {
    await render('/g/kino')
    expect(text()).toMatch(/Створена 1 грудня 2026/)
    const all = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Усі учасники')
    expect(all?.getAttribute('href')).toBe('/g/kino/members')
  })
})

describe('GroupMembersPage', () => {
  it('lists the members with their roles, and the next page on request', async () => {
    await render('/g/kino/members')
    expect(text()).toContain('Людина 1')
    expect(text()).toContain('власник')
    await act(async () => button('Показати ще')!.click())
    expect(calls()).toContain('GET /groups/kino/members?status=active&limit=50&cursor=next')
    expect(text()).toContain('Людина 3')
    expect(button('Показати ще')).toBeUndefined()
  })

  it('shows a member once when they come back on a later page, and names the avatar link', async () => {
    vi.mocked(api).mockImplementation(async (path: string) => {
      if (path === '/groups/kino') return view
      return path.includes('cursor=')
        ? { items: [member(2), member(3)], nextCursor: 'more' }
        : { items: [member(1, 'owner'), member(2)], nextCursor: 'next' }
    })
    await render('/g/kino/members')
    await act(async () => button('Показати ще')!.click())
    const rows = [...container.querySelectorAll('li')]
    expect(rows.filter((r) => r.textContent?.includes('Людина 2'))).toHaveLength(1)
    expect(rows).toHaveLength(3)
    expect(button('Показати ще')).toBeDefined()
    expect(rows[0].querySelector('a[title="Людина 1"]')).not.toBeNull()
  })
})

describe('GroupPage: rules', () => {
  it('shows the rules, line by line, when the group has them', async () => {
    view = groupView('open', null, { rules: '1. Be kind.\n2. No ads.' })
    await render('/g/kino')
    expect(text()).toContain('Правила групи')
    expect(text()).toContain('1. Be kind.\n2. No ads.')
  })
})

describe('GroupSettingsPage', () => {
  const field = (name: string) => container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!
  function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    act(() => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  async function submit() {
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('turns away someone who may not change the group', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    await render('/g/kino/settings')
    expect(text()).toContain('Змінювати групу можуть лише її адміністратори й власники.')
    expect(container.querySelector('form')).toBeNull()
  })

  it('sends only what changed, keeps the address, and clears emptied text', async () => {
    view = groupView('open', { role: 'owner', status: 'active' }, { description: 'Старий опис', topics: ['кіно'] })
    vi.mocked(updateGroup).mockResolvedValue(view)
    await render('/g/kino/settings')
    expect(field('slug')).toBeNull()
    expect(text()).toContain('@kino@pletyvo.net.ua')
    expect(field('name').value).toBe('Кіноклуб')
    type(field('description'), '   ')
    type(field('rules'), '  Пишіть по темі.  ')
    await submit()
    expect(updateGroup).toHaveBeenCalledWith('kino', { description: null, rules: 'Пишіть по темі.' })
  })

  it('uploads a new picture first, and removes the old cover', async () => {
    const picture = { url: 'https://pletyvo.net.ua/m/a.webp', smallUrl: 'https://pletyvo.net.ua/m/a-small.webp' }
    view = groupView('open', { role: 'admin', status: 'active' })
    view = { ...view, appearance: { ...view.appearance, cover: picture as GroupView['appearance']['cover'] } }
    vi.mocked(updateGroup).mockResolvedValue(view)
    vi.mocked(uploadImage).mockResolvedValue('media-1')
    URL.createObjectURL = vi.fn(() => 'blob:avatar')
    URL.revokeObjectURL = vi.fn()
    await render('/g/kino/settings')
    const [avatarInput] = container.querySelectorAll<HTMLInputElement>('input[type="file"]')
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    Object.defineProperty(avatarInput, 'files', { value: [file] })
    act(() => {
      avatarInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const remove = [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Прибрати')
    await act(async () => remove[remove.length - 1].click())
    await submit()
    expect(uploadImage).toHaveBeenCalledWith('avatar', file)
    expect(updateGroup).toHaveBeenCalledWith('kino', { avatarMediaId: 'media-1', coverMediaId: null })
  })
})

describe('GroupPage: whom to write as', () => {
  const torvald = {
    actor: {
      id: 'persona-1',
      type: 'persona',
      username: 'p_abc123def456',
      handle: '@p_abc123def456@pletyvo.net.ua',
      displayName: 'Торвальд',
      verified: false,
      url: 'https://pletyvo.net.ua/personas/p_abc123def456',
      avatar: null,
      persona: { accent: 'oak', deleted: false },
    },
  }
  let sent: { path: string; body: Record<string, unknown> }[]

  beforeEach(() => {
    localStorage.clear()
    sent = []
    const base = vi.mocked(api).getMockImplementation()!
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === '/groups/kino/personas/mine') return { items: [torvald] }
      if (init?.method === 'POST' && path === '/walls/kino/posts') {
        sent.push({ path, body: init.body as Record<string, unknown> })
        return {
          id: `post-${sent.length}`,
          url: `https://pletyvo.net.ua/posts/post-${sent.length}`,
          author: torvald.actor,
          writtenBy: null,
          wall: { ...torvald.actor, id: 'g-kino', type: 'group', persona: null },
          content: '<p>…</p>',
          visibility: 'public',
          media: [],
          createdAt: '2026-12-15T10:00:00.000Z',
          editedAt: null,
          pinned: false,
          comments: 0,
          likes: { count: 0, liked: false },
          share: null,
          permissions: { edit: true, delete: true, comment: true, share: true, pin: false },
        }
      }
      return base(path, init as never)
    })
  })

  const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const radio = (name: string) => radios().find((r) => r.textContent?.includes(name))!
  const pinBox = () => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes('Закріпити вгорі групи'))
  async function publish(words: string) {
    const field = container.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('lists the user and their personas, and the group for a moderator', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    await render('/g/kino')
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(radio('Торвальд')).toBeDefined()
    expect(radio('Кіноклуб')).toBeDefined()
  })

  it('leaves the group out for a member', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    await render('/g/kino')
    expect(radios()).toHaveLength(2)
  })

  it('posts as the persona chosen, and remembers it for the group', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    await render('/g/kino')
    act(() => radio('Торвальд').click())
    await publish('Скриня сама відчинилась')
    expect(sent.at(-1)?.body).toMatchObject({ content: 'Скриня сама відчинилась', as: 'persona-1' })
    expect(sent.at(-1)?.body.pinned).toBeUndefined()

    act(() => root.unmount())
    container.remove()
    await render('/g/kino')
    expect(radio('Торвальд').getAttribute('aria-checked')).toBe('true')
  })

  it('says who sees it’s the user, as the persona says', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    Object.assign(torvald, { ownerVisibleTo: 'members' })
    try {
      await render('/g/kino')
      act(() => radio('Торвальд').click())
      expect(text()).toContain('Учасники групи бачать, що це ви')
    } finally {
      Object.assign(torvald, { ownerVisibleTo: undefined })
    }
  })

  it('comments as the identity chosen for the group, and remembers a change made there', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    rememberIdentity('kino', 'persona-1')
    const base = vi.mocked(api).getMockImplementation()!
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path.startsWith('/walls/kino/posts') && !init?.method) {
        return {
          items: [
            {
              id: 'post-1',
              url: 'https://pletyvo.net.ua/posts/post-1',
              author: { ...torvald.actor, id: 'u-9', type: 'person', persona: null },
              writtenBy: null,
              wall: { ...torvald.actor, id: 'g-kino', type: 'group', persona: null },
              content: '<p>…</p>',
              visibility: 'public',
              media: [],
              createdAt: '2026-12-15T10:00:00.000Z',
              editedAt: null,
              pinned: false,
              comments: 0,
              likes: { count: 0, liked: false },
              share: null,
              permissions: { edit: false, delete: false, comment: true, share: true, pin: false },
            },
          ],
          nextCursor: null,
        }
      }
      if (path.startsWith('/posts/post-1/comments')) return { items: [], nextCursor: null }
      return base(path, init as never)
    })
    await render('/g/kino')
    const open = [...container.querySelectorAll<HTMLButtonElement>('article button')].find((b) => /Коментар/.test(b.textContent ?? ''))!
    await act(async () => open.click())
    const switcher = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Коментувати як"]')!
    expect(switcher().getAttribute('aria-label')).toBe('Коментувати як: Торвальд')
    act(() => switcher().click())
    expect(localStorage.getItem('pletyvo.postAs.kino')).toBe('me')
    expect(radios()[0].getAttribute('aria-checked')).toBe('true')
  })

  it('waits for the remembered profile rather than posting as the user meanwhile', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    rememberIdentity('kino', 'persona-1')
    const base = vi.mocked(api).getMockImplementation()!
    let fail!: (reason: Error) => void
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === '/groups/kino/personas/mine') return new Promise((_, reject) => (fail = reject))
      return base(path, init as never)
    })
    await render('/g/kino')
    expect(container.querySelector('textarea')).toBeNull()
    // The wall itself is read meanwhile.
    expect(text()).toContain('Тут ще немає дописів.')
    await act(async () => fail(new Error('offline')))
    expect(container.querySelector('textarea')).toBeNull()
    expect(button('Спробувати ще раз')).toBeDefined()
    expect(text()).toContain('Тут ще немає дописів.')
  })

  it('posts as the user when their profiles can’t be read and none was remembered', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    const base = vi.mocked(api).getMockImplementation()!
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === '/groups/kino/personas/mine') throw new Error('offline')
      return base(path, init as never)
    })
    await render('/g/kino')
    expect(container.querySelector('textarea')).not.toBeNull()
  })

  it('moves the choice with the arrow keys, one tab stop for all', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    await render('/g/kino')
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1])
    radios()[0].focus()
    act(() => radios()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(document.activeElement).toBe(radio('Торвальд'))
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1])
    act(() => radios()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    act(() => radios()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true'])
    act(() => radios()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
    expect(radios()[0].getAttribute('aria-checked')).toBe('true')
  })

  it('offers pinning only when writing as the group', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    await render('/g/kino')
    expect(pinBox()).toBeUndefined()
    act(() => radio('Кіноклуб').click())
    act(() => pinBox()!.click())
    await publish('Сесія в неділю')
    expect(sent.at(-1)?.body).toMatchObject({ as: 'g-kino', pinned: true })
  })

  it('lets a member post as the group when the group lets them, without pinning', async () => {
    view = groupView(
      'open',
      { role: 'member', status: 'active' },
      {
        membersWriteAsGroup: true,
        permissions: { edit: false, post: true, writeAsGroup: true, moderate: false, seeMembers: true },
      },
    )
    await render('/g/kino')
    expect(radio('Кіноклуб').textContent).not.toContain('для модераторів')
    act(() => radio('Кіноклуб').click())
    expect(pinBox()).toBeUndefined()
    expect(text()).toContain('Інші учасники не бачать, що це ви, модератори бачать.')
    await publish('Хто бачив кубики?')
    expect(sent.at(-1)?.body).toMatchObject({ as: 'g-kino' })
    expect(sent.at(-1)?.body).not.toMatchObject({ pinned: true })
  })

  it('leaves the group out for a member when the group doesn’t let them', async () => {
    view = groupView('open', { role: 'member', status: 'active' })
    await render('/g/kino')
    expect(radios().map((r) => r.textContent)).not.toContainEqual(expect.stringContaining('Кіноклуб'))
  })
})

describe('GroupSettingsPage: personas', () => {
  it('turns personas off for the group', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    vi.mocked(updateGroup).mockResolvedValue(view)
    await render('/g/kino/settings')
    const allow = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) =>
      box.closest('label')?.textContent?.includes('Дозволити профілі в групі'),
    )!
    expect(allow.checked).toBe(true)
    act(() => allow.click())
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(updateGroup).toHaveBeenCalledWith('kino', { personasAllowed: false })
  })

  it('lets members post as the group', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    vi.mocked(updateGroup).mockResolvedValue(view)
    await render('/g/kino/settings')
    const allow = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) =>
      box.closest('label')?.textContent?.includes('Дозволити учасникам писати від імені групи'),
    )!
    expect(allow.checked).toBe(false)
    act(() => allow.click())
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(updateGroup).toHaveBeenCalledWith('kino', { membersWriteAsGroup: true })
  })

  it('hides the member list', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    vi.mocked(updateGroup).mockResolvedValue(view)
    await render('/g/kino/settings')
    const hide = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((box) =>
      box.closest('label')?.textContent?.includes('Приховати список учасників'),
    )!
    expect(hide.checked).toBe(false)
    act(() => hide.click())
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(updateGroup).toHaveBeenCalledWith('kino', { membersHidden: true })
  })
})

describe('hidden members', () => {
  const hidden = (role: Membership['role']) =>
    groupView(
      'open',
      { role, status: 'active' },
      {
        membersHidden: true,
        permissions: {
          edit: false,
          post: true,
          writeAsGroup: false,
          moderate: role !== 'member',
          seeMembers: role !== 'member',
        },
      },
    )

  it('shows a member the count and a note, not who is in the group', async () => {
    view = hidden('member')
    const base = vi.mocked(api).getMockImplementation()!
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/groups/kino/members')) throw new ApiError(403, 'MEMBERS_HIDDEN', 'hidden')
      return base(path, init as never)
    })
    await render('/g/kino')
    expect(text()).toContain('Хто в групі, бачать лише її модератори.')
    expect(text()).not.toContain('Усі учасники')
    act(() => root.unmount())
    container.remove()
    await render('/g/kino/members')
    expect(text()).toContain('Хто в групі, бачать лише її модератори.')
    expect(button('Спробувати ще раз')).toBeUndefined()
  })

  it('shows moderators the list as before', async () => {
    view = hidden('moderator')
    await render('/g/kino')
    expect(text()).not.toContain('Хто в групі, бачать лише її модератори.')
    expect(text()).toContain('Усі учасники')
  })
})

describe('GroupSettingsPage: members tab', () => {
  const moderator = () =>
    groupView(
      'open',
      { role: 'moderator', status: 'active' },
      { permissions: { edit: false, post: true, writeAsGroup: true, moderate: true, seeMembers: true } },
    )
  const sentTo: string[] = []

  beforeEach(() => {
    sentTo.length = 0
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === '/groups/kino') return view
      if (init?.method === 'DELETE') {
        sentTo.push(`DELETE ${path}`)
        return undefined
      }
      if (init?.method === 'PATCH') {
        sentTo.push(`PATCH ${path} ${JSON.stringify(init.body)}`)
        return { ...member(2), status: 'banned' }
      }
      if (path.startsWith('/groups/kino/members?status=banned')) {
        return { items: [{ ...member(4), status: 'banned' }], nextCursor: null }
      }
      if (path.startsWith('/groups/kino/members?status=active')) {
        return { items: [member(1, 'owner'), member(2), member(3)], nextCursor: null }
      }
      throw new Error(`unexpected ${path}`)
    })
  })

  const rowOf = (name: string) => [...container.querySelectorAll('li')].find((li) => li.textContent?.includes(name))!
  const buttonIn = (el: Element, label: string) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined
  const dialog = () => container.querySelector('dialog[open]')!

  it('takes a moderator to the members tab alone', async () => {
    view = moderator()
    await render('/g/kino/settings')
    expect([...container.querySelectorAll('nav a')].map((a) => a.textContent)).toEqual(['Учасники'])
    expect(container.querySelector('nav a')!.getAttribute('aria-current')).toBe('page')
    expect(container.querySelector('form')).toBeNull()
  })

  it('gives admins both tabs', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    await render('/g/kino/settings')
    expect([...container.querySelectorAll('nav a')].map((a) => a.textContent)).toEqual(['Група', 'Учасники'])
    expect(container.querySelector('form')).not.toBeNull()
  })

  it('kicks, bans and unbans only those below the moderator, each after asking', async () => {
    view = moderator()
    await render('/g/kino/settings/members')
    expect(buttonIn(rowOf('Людина 1'), 'Вилучити')).toBeUndefined()

    act(() => buttonIn(rowOf('Людина 3'), 'Вилучити')!.click())
    expect(dialog().textContent).toContain('Вилучити Людина 3 з групи?')
    await act(async () => buttonIn(dialog(), 'Вилучити')!.click())
    expect(sentTo).toEqual(['DELETE /groups/kino/members/person3?expect=active'])
    expect(text()).not.toContain('Людина 3')

    act(() => buttonIn(rowOf('Людина 2'), 'Заблокувати')!.click())
    await act(async () => buttonIn(dialog(), 'Заблокувати')!.click())
    expect(sentTo.at(-1)).toBe('PATCH /groups/kino/members/person2 {"status":"banned"}')
    // Now among the bans, to be lifted.
    expect(buttonIn(rowOf('Людина 2'), 'Розблокувати')).toBeDefined()

    act(() => buttonIn(rowOf('Людина 4'), 'Розблокувати')!.click())
    await act(async () => buttonIn(dialog(), 'Розблокувати')!.click())
    expect(sentTo.at(-1)).toBe('DELETE /groups/kino/members/person4?expect=banned')
    expect(text()).not.toContain('Людина 4')
  })

  it('reads the lists afresh when someone else changed the membership first', async () => {
    view = moderator()
    const base = vi.mocked(api).getMockImplementation()!
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'DELETE') throw new ApiError(409, 'MEMBERSHIP_CHANGED', 'Змінилося')
      return base(path, init as never)
    })
    await render('/g/kino/settings/members')
    const reads = () => calls().filter((c) => c.startsWith('GET /groups/kino/members')).length
    const before = reads()
    act(() => buttonIn(rowOf('Людина 3'), 'Вилучити')!.click())
    await act(async () => buttonIn(dialog(), 'Вилучити')!.click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Змінилося')
    expect(reads()).toBe(before + 2)
    expect(text()).toContain('Людина 3')
  })

  it('shows a kicked member who came back, on a later page', async () => {
    view = moderator()
    const back = { ...member(3), joinedAt: '2026-12-15T12:00:00.000Z' }
    const base = vi.mocked(api).getMockImplementation()!
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path.startsWith('/groups/kino/members?status=active')) {
        return path.includes('cursor=')
          ? { items: [back], nextCursor: null }
          : { items: [member(1, 'owner'), member(3)], nextCursor: 'next' }
      }
      return base(path, init as never)
    })
    await render('/g/kino/settings/members')
    act(() => buttonIn(rowOf('Людина 3'), 'Вилучити')!.click())
    await act(async () => buttonIn(dialog(), 'Вилучити')!.click())
    expect(text()).not.toContain('Людина 3')
    await act(async () => button('Показати ще')!.click())
    expect(text()).toContain('Людина 3')
  })

  it('keeps the Members tab from leaving the form while it saves', async () => {
    view = groupView('open', { role: 'owner', status: 'active' })
    let finish!: (value: GroupView) => void
    vi.mocked(updateGroup).mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    await render('/g/kino/settings')
    const name = container.querySelector<HTMLInputElement>('input[name="name"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Кіноклуб на Подолі')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const membersTab = [...container.querySelectorAll('nav a')].find((a) => a.textContent === 'Учасники')!
    expect(membersTab.getAttribute('aria-disabled')).toBe('true')
    await act(async () => finish(view))
  })
})
