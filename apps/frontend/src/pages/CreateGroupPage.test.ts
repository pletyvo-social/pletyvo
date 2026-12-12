import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { ApiError } from '../lib/api'
import { createGroup } from '../lib/groups'
import { MyProfileContext, type MyProfileStore } from '../lib/myProfile'
import { CreateGroupPage } from './CreateGroupPage'

vi.mock('../lib/groups', async (original) => ({
  ...(await original<typeof import('../lib/groups')>()),
  createGroup: vi.fn(),
}))

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const store = { profile: { username: 'olena', handle: '@olena@pletyvo.net.ua' }, save: vi.fn() } as unknown as MyProfileStore

let container: HTMLDivElement
let root: Root

function render() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root.render(
      createElement(
        MyProfileContext,
        { value: store },
        createElement(
          MemoryRouter,
          { initialEntries: ['/groups/new'] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: 'groups/new', element: createElement(CreateGroupPage) }),
            createElement(Route, { path: 'g/:slug', element: createElement('p', { id: 'group-page' }, 'group page') }),
          ),
        ),
      ),
    ),
  )
}

const field = (name: string) => container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!
const topicBox = () => container.querySelector<HTMLInputElement>('input[enterkeyhint="done"]')!

/** Types into a controlled input the way React notices. */
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function press(input: HTMLElement, key: string, isComposing = false) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true }))
  })
}

async function submit() {
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  vi.mocked(createGroup).mockReset()
  render()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('CreateGroupPage', () => {
  it('suggests the address from the name until the person types their own', () => {
    type(field('name'), 'Кіноклуб на Подолі')
    expect(field('slug').value).toBe('kinoklub_na_podoli')
    expect(container.textContent).toContain('@kinoklub_na_podoli@pletyvo.net.ua')

    type(field('slug'), 'Kino Podil')
    expect(field('slug').value).toBe('kino_podil')
    type(field('name'), 'Кіноклуб')
    expect(field('slug').value).toBe('kino_podil')
  })

  it('turns typed words into topics, refusing what the server would refuse', () => {
    type(topicBox(), '#Кіно')
    press(topicBox(), 'Enter')
    type(topicBox(), 'кіно')
    press(topicBox(), ',')
    expect([...container.querySelectorAll('[aria-label^="Прибрати тему"]')]).toHaveLength(1)

    type(topicBox(), 'два слова')
    press(topicBox(), 'Enter')
    expect(topicBox().getAttribute('aria-invalid')).toBe('true')
    expect(container.textContent).toContain('Тема: одне слово')
  })

  it('leaves Enter alone while an input method is still composing', () => {
    type(topicBox(), 'にほん')
    press(topicBox(), 'Enter', true)
    expect(topicBox().value).toBe('にほん')
    expect(container.querySelectorAll('[aria-label^="Прибрати тему"]')).toHaveLength(0)
    press(topicBox(), 'Enter')
    expect(container.querySelectorAll('[aria-label^="Прибрати тему"]')).toHaveLength(1)
  })

  it('checks the name and address before sending', async () => {
    await submit()
    expect(createGroup).not.toHaveBeenCalled()
    expect(field('name').getAttribute('aria-invalid')).toBe('true')
    expect(field('slug').getAttribute('aria-invalid')).toBe('true')
  })

  it('sends the group and opens its page', async () => {
    vi.mocked(createGroup).mockResolvedValue({ slug: 'kino_podil' } as Awaited<ReturnType<typeof createGroup>>)
    type(field('name'), '  Кіноклуб на Подолі ')
    type(field('slug'), 'kino_podil')
    type(field('description'), 'Щочетверга.')
    type(topicBox(), 'кіно')
    press(topicBox(), 'Enter')
    // A topic left in the box goes too.
    type(topicBox(), 'поділ')
    const request = container.querySelectorAll<HTMLInputElement>('input[name="joinPolicy"]')[1]
    act(() => request.click())

    await submit()
    expect(createGroup).toHaveBeenCalledWith({
      slug: 'kino_podil',
      name: 'Кіноклуб на Подолі',
      description: 'Щочетверга.',
      topics: ['кіно', 'поділ'],
      joinPolicy: 'request',
      postPolicy: 'members',
      accent: 'oak',
      coverPattern: 'weave',
    })
    expect(container.querySelector('#group-page')).not.toBeNull()
  })

  it('says when the address is taken', async () => {
    vi.mocked(createGroup).mockRejectedValue(new ApiError(409, 'NAME_TAKEN', 'taken'))
    type(field('name'), 'Кіно')
    type(field('slug'), 'olena')
    await submit()
    expect(field('slug').getAttribute('aria-invalid')).toBe('true')
    expect(container.textContent).toContain('Ця адреса вже зайнята')
  })
})
