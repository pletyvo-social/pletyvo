import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { api } from '../lib/api'
import { MyProfileContext, type MyProfileStore } from '../lib/myProfile'
import type { Persona } from '../lib/personas'
import { PersonasPage } from './PersonasPage'

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: vi.fn(),
}))
vi.mock('../lib/media', () => ({ uploadImage: vi.fn() }))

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
let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  mine = []
  allowed = true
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
        membership: { role: 'member', status: 'active' },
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
    expect(text()).toContain('Торвальд')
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
    mine = [persona(1, 'Торвальд')]
    await render()
    act(() => button('Видалити')!.click())
    expect(text()).toContain('Видалити профіль «Торвальд»?')
    expect(vi.mocked(api).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    await confirmDelete()
    expect(vi.mocked(api)).toHaveBeenCalledWith('/personas/p_000000000001', { method: 'DELETE' })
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
  })

  it('says when the group turned personas off', async () => {
    allowed = false
    await render()
    expect(text()).toContain('Адміністратори вимкнули профілі в цій групі')
    expect(button('Створити профіль')).toBeUndefined()
  })
})
