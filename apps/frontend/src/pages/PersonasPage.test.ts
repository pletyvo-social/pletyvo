import { api } from '@pletyvo/api-client/api'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import type { Persona } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { PersonasPage } from './PersonasPage'

vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: vi.fn(),
}))
vi.mock('@pletyvo/api-client/media', () => ({ uploadImage: vi.fn() }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const store = {
  profile: { username: 'sergii', handle: '@sergii@pletyvo.net.ua', displayName: 'Сергій' },
} as unknown as MyProfileStore

const persona = (n: number, name: string): Persona => ({
  actor: {
    id: `persona-${n}`,
    type: 'persona',
    username: `p_00000000000${n}`,
    handle: `@p_00000000000${n}@pletyvo.net.ua`,
    displayName: name,
    verified: false,
    url: `https://pletyvo.net.ua/personas/p_00000000000${n}`,
    avatar: null,
    persona: { accent: 'sand', deleted: false },
  },
  bio: null,
  accent: 'sand',
  group: { slug: 'kino', handle: '@kino@pletyvo.net.ua', name: 'Кіноклуб' },
  createdAt: '2026-12-01T10:00:00.000Z',
  deleted: false,
  writtenBy: null,
  ownerVisibleTo: 'moderators',
  permissions: { edit: true },
})

let mine: Persona[]
let allowed: boolean
let member: boolean
let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  mine = []
  allowed = true
  member = true
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  vi.mocked(api).mockReset()
  vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === '/groups/kino')
      return {
        id: 'g-kino',
        slug: 'kino',
        handle: '@kino@pletyvo.net.ua',
        name: 'Кіноклуб',
        personasAllowed: allowed,
        membership: member ? { role: 'member', status: 'active' } : null,
        permissions: { edit: false, post: true, writeAsGroup: false, moderate: false },
        appearance: { avatar: null },
      }
    if (path === '/groups/kino/personas/mine') return { items: mine }
    if (init?.method === 'POST' && path === '/groups/kino/personas') {
      const made = persona(9, (init.body as { name: string }).name)
      mine = [...mine, made]
      return made
    }
    if (init?.method === 'DELETE') return undefined
    throw new Error(`unexpected ${path}`)
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render() {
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
          { initialEntries: ['/g/kino/personas'] },
          createElement(Routes, null, createElement(Route, { path: 'g/:slug/personas', element: createElement(PersonasPage) })),
        ),
      ),
    ),
  )
}

const text = () => container.textContent ?? ''
/** The names in the list of the user's profiles. */
const listed = () => [...container.querySelectorAll('li a')].map((link) => link.textContent)
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('PersonasPage', () => {
  it('creates a persona from the form and lists it', async () => {
    await render()
    type(container.querySelector<HTMLInputElement>('[name="name"]')!, 'Торвальд')
    type(container.querySelector<HTMLTextAreaElement>('[name="bio"]')!, 'Клірик із Залізних гір')
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const create = vi.mocked(api).mock.calls.find(([path, init]) => init?.method === 'POST' && path === '/groups/kino/personas')
    expect(create?.[1]?.body).toEqual({
      name: 'Торвальд',
      bio: 'Клірик із Залізних гір',
      avatarMediaId: null,
      accent: 'sand',
      ownerVisibleTo: 'moderators',
    })
    expect(text()).toContain('Ваші профілі в цій групі')
    expect(listed()).toEqual(['Торвальд'])
  })

  it('asks for a name first', async () => {
    await render()
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(text()).toContain('Дайте профілю ім’я.')
    expect(vi.mocked(api).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('makes no fourth one', async () => {
    mine = [persona(1, 'Торвальд'), persona(2, 'Елвіра'), persona(3, 'Гліб')]
    await render()
    expect(button('Створити профіль')).toBeUndefined()
    expect(text()).toContain('найбільше')
  })

  const confirmDelete = async () => {
    const confirm = [...container.querySelectorAll('dialog button')].find((b) => b.textContent?.trim() === 'Видалити') as HTMLButtonElement
    await act(async () => confirm.click())
  }

  it('asks before deleting one, then deletes it, keeping what it wrote', async () => {
    mine = [persona(1, 'Торвальд'), persona(2, 'Елвіра')]
    await render()
    act(() => button('Видалити')!.click())
    expect(text()).toContain('Видалити профіль «Торвальд»?')
    expect(vi.mocked(api).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    await confirmDelete()
    expect(vi.mocked(api)).toHaveBeenCalledWith('/personas/p_000000000001', { method: 'DELETE' })
    expect(listed()).toEqual(['Елвіра'])
  })

  it('deletes what it wrote too, when asked', async () => {
    mine = [persona(1, 'Торвальд')]
    await render()
    act(() => button('Видалити')!.click())
    const box = [...container.querySelectorAll<HTMLInputElement>('dialog input[type="checkbox"]')][0]
    expect(box.closest('label')?.textContent).toContain('Видалити й усі його дописи та коментарі')
    act(() => box.click())
    await confirmDelete()
    expect(vi.mocked(api)).toHaveBeenCalledWith('/personas/p_000000000001?withPosts=true', { method: 'DELETE' })
  })

  it('shows no form until the list is in, and holds the list’s buttons while saving', async () => {
    mine = [persona(1, 'Торвальд'), persona(2, 'Елвіра')]
    const base = vi.mocked(api).getMockImplementation()!
    let list!: (value: unknown) => void
    let saved!: (value: unknown) => void
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === '/groups/kino/personas/mine') return new Promise((resolve) => (list = resolve))
      if (init?.method === 'PATCH') return new Promise((resolve) => (saved = resolve))
      return base(path, init as never)
    })
    await render()
    expect(container.querySelector('form')).toBeNull()
    await act(async () => list({ items: mine }))
    const edits = () => [...container.querySelectorAll<HTMLButtonElement>('li button')]
    act(() => edits()[0].click())
    type(container.querySelector<HTMLInputElement>('[name="name"]')!, 'Торвальд Мудрий')
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(edits().every((b) => b.disabled)).toBe(true)
    await act(async () => saved({ ...mine[0], actor: { ...mine[0].actor, displayName: 'Торвальд Мудрий' } }))
    expect(edits().every((b) => !b.disabled)).toBe(true)
    expect(listed()).toEqual(['Торвальд Мудрий', 'Елвіра'])
  })

  it('says that the list couldn’t be read, and reads it again on request', async () => {
    mine = [persona(1, 'Торвальд')]
    const base = vi.mocked(api).getMockImplementation()!
    let lost = true
    vi.mocked(api).mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (lost && path === '/groups/kino/personas/mine') throw new Error('lost')
      return base(path, init as never)
    })
    await render()
    expect(container.querySelector('form')).toBeNull()
    lost = false
    await act(async () => button('Спробувати ще раз')!.click())
    expect(text()).toContain('Торвальд')
    expect(button('Спробувати ще раз')).toBeUndefined()
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === '/groups/kino/personas/mine')).toHaveLength(2)
  })

  it('asks for nobody’s profiles for someone who isn’t in the group', async () => {
    member = false
    await render()
    expect(text()).toContain('Приєднайтеся до групи')
    expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual(['/groups/kino'])
  })

  it('says when the group turned personas off', async () => {
    allowed = false
    await render()
    expect(text()).toContain('Адміністратори вимкнули профілі в цій групі')
    expect(button('Створити профіль')).toBeUndefined()
  })
})
