import { ApiError } from '@pletyvo/api-client/api'
import { clearSession } from '@pletyvo/api-client/session'
import { signedInElsewhere } from '@pletyvo/api-client/test/session'
import { createGroup, updateGroup } from '@pletyvo/core/groups'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import type { GroupView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import i18n from '../i18n'
import { CreateGroupPage, GroupForm } from './CreateGroupPage'

vi.mock('@pletyvo/core/groups', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/groups')>()),
  createGroup: vi.fn(),
  updateGroup: vi.fn(),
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
          { initialEntries: ['/g/new'] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: 'g/new', element: createElement(CreateGroupPage) }),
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

function press(input: HTMLElement, key: string, isComposing = false, keyCode = 0) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, keyCode, bubbles: true }))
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
  vi.mocked(updateGroup).mockReset()
  render()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

const accountChanged = 'В іншій вкладці ви увійшли в інший акаунт'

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

  it('offers no search setting to a group not yet made: it shows in search until its admins hide it', () => {
    expect(container.textContent).not.toContain('Не показувати в пошуку')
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

  it('sends nothing, and says to reload, once another account signed in in another tab', async () => {
    const { createGroup: send } = await vi.importActual<typeof import('@pletyvo/core/groups')>('@pletyvo/core/groups')
    vi.mocked(createGroup).mockImplementation(send)
    const fetch = await signedInElsewhere()
    type(field('name'), 'Кіноклуб')
    type(field('slug'), 'kino_podil')
    await submit()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain(accountChanged)
    expect(container.querySelector('#group-page')).toBeNull()
  })

  it('says when the address is taken', async () => {
    vi.mocked(createGroup).mockRejectedValue(new ApiError(409, 'NAME_TAKEN', 'taken'))
    type(field('name'), 'Кіно')
    type(field('slug'), 'olena')
    await submit()
    expect(field('slug').getAttribute('aria-invalid')).toBe('true')
    expect(container.textContent).toContain('Ця адреса вже зайнята')
  })

  it('leaves Enter alone when Safari reports the composing Enter as keyCode 229', () => {
    type(topicBox(), 'にほん')
    press(topicBox(), 'Enter', false, 229)
    expect(topicBox().value).toBe('にほん')
    expect(container.querySelectorAll('[aria-label^="Прибрати тему"]')).toHaveLength(0)
  })

  it('turns commas that arrive by paste into topics, keeping the rest in the box', () => {
    type(topicBox(), 'кіно, театр,по')
    expect(container.querySelectorAll('[aria-label^="Прибрати тему"]')).toHaveLength(2)
    expect(topicBox().value).toBe('по')

    type(topicBox(), 'два слова,ще')
    expect(container.querySelectorAll('[aria-label^="Прибрати тему"]')).toHaveLength(2)
    expect(topicBox().value).toBe('два слова,ще')
    expect(topicBox().getAttribute('aria-invalid')).toBe('true')
  })

  it('puts focus back in the topic box after removing a topic, from four or five', () => {
    for (const word of ['а', 'б', 'в', 'г']) {
      type(topicBox(), word)
      press(topicBox(), 'Enter')
    }
    act(() => container.querySelector<HTMLElement>('[aria-label="Прибрати тему «а»"]')!.click())
    expect(document.activeElement).toBe(topicBox())

    type(topicBox(), 'д')
    press(topicBox(), 'Enter')
    type(topicBox(), 'е')
    topicBox().focus()
    press(topicBox(), 'Enter')
    expect(container.querySelector('input[enterkeyhint="done"]')).toBeNull()
    act(() => container.querySelector<HTMLElement>('[aria-label="Прибрати тему «б»"]')!.click())
    expect(document.activeElement).toBe(topicBox())
  })

  it('moves focus on when the fifth topic hides the box', () => {
    for (const word of ['а', 'б', 'в', 'г', 'д']) {
      type(topicBox(), word)
      topicBox().focus()
      press(topicBox(), 'Enter')
    }
    expect(container.querySelector('input[enterkeyhint="done"]')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('input[name="joinPolicy"]:checked'))
  })

  it('moves focus to the topic box when sending with a topic that is not one', async () => {
    type(field('name'), 'Кіно')
    type(field('slug'), 'kino_podil')
    type(topicBox(), 'два слова')
    await submit()
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))))
    expect(createGroup).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(topicBox())
  })

  it('keeps a pasted word past the fifth topic in the box, says why, and focuses it on sending', async () => {
    type(field('name'), 'Кіно')
    type(field('slug'), 'kino_podil')
    topicBox().focus()
    type(topicBox(), 'а,б,в,г,д,е')
    expect(container.querySelectorAll('[aria-label^="Прибрати тему"]')).toHaveLength(5)
    expect(topicBox().value).toBe('е')
    expect(topicBox().getAttribute('aria-invalid')).toBe('true')
    expect(container.textContent).toContain('Не більше 5 тем.')
    expect(document.activeElement).toBe(topicBox())

    act(() => field('name').focus())
    await submit()
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))))
    expect(createGroup).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(topicBox())
  })

  it('hides the box of a full list once the word that did not fit is gone, and moves focus on', () => {
    topicBox().focus()
    type(topicBox(), 'а,б,в,г,д,е,')
    expect(topicBox().value).toBe('е')
    expect(container.textContent).toContain('Не більше 5 тем.')

    type(topicBox(), '')
    expect(container.querySelector('input[enterkeyhint="done"]')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('input[name="joinPolicy"]:checked'))
  })
})

describe('GroupForm in settings', () => {
  const group = {
    slug: 'kino_podil',
    handle: '@kino_podil@pletyvo.net.ua',
    name: 'Кіноклуб',
    description: null,
    rules: null,
    topics: ['кіно'],
    joinPolicy: 'open',
    postPolicy: 'members',
    personasAllowed: true,
    membersWriteAsGroup: false,
    membersHidden: false,
    hiddenFromSearch: false,
    appearance: { accent: 'oak', coverPattern: 'weave', avatar: null, cover: null },
    counts: { members: 3, posts: 1 },
  } as unknown as GroupView

  function renderSettings() {
    act(() => root.unmount())
    container.remove()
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
            { initialEntries: ['/g/kino_podil/settings'] },
            createElement(
              Routes,
              null,
              createElement(Route, { path: 'g/:slug/settings', element: createElement(GroupForm, { group }) }),
              createElement(Route, { path: 'g/:slug', element: createElement('p', { id: 'group-page' }, 'group page') }),
            ),
          ),
        ),
      ),
    )
  }

  it('goes back without a request when nothing changed', async () => {
    renderSettings()
    await submit()
    expect(updateGroup).not.toHaveBeenCalled()
    expect(container.querySelector('#group-page')).not.toBeNull()
  })

  it('sends only what changed, and holds the fields while it is on its way', async () => {
    let finish!: () => void
    vi.mocked(updateGroup).mockReturnValue(new Promise((resolve) => (finish = () => resolve(group))))
    renderSettings()
    type(field('name'), 'Кіноклуб Поділ')
    act(() => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await act(async () => {})
    expect(updateGroup).toHaveBeenCalledWith('kino_podil', { name: 'Кіноклуб Поділ' })
    expect(field('name').matches(':disabled')).toBe(true)
    expect(topicBox().matches(':disabled')).toBe(true)
    await act(async () => finish())
    expect(container.querySelector('#group-page')).not.toBeNull()
  })

  it('uploads no picture and saves nothing once another account signed in in another tab', async () => {
    const fetch = await signedInElsewhere()
    const { createObjectURL, revokeObjectURL } = URL
    onTestFinished(() => void Object.assign(URL, { createObjectURL, revokeObjectURL }))
    URL.createObjectURL = vi.fn(() => 'blob:avatar')
    URL.revokeObjectURL = vi.fn()
    renderSettings()
    const [avatarInput] = container.querySelectorAll<HTMLInputElement>('input[type="file"]')
    Object.defineProperty(avatarInput, 'files', { value: [new File(['x'], 'a.png', { type: 'image/png' })] })
    act(() => {
      avatarInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await submit()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(updateGroup).not.toHaveBeenCalled()
    expect(container.textContent).toContain(accountChanged)
  })

  it('lets the fields be edited again when saving fails', async () => {
    vi.mocked(updateGroup).mockRejectedValue(new ApiError(500, 'INTERNAL', 'broken'))
    renderSettings()
    type(field('name'), 'Кіноклуб Поділ')
    await submit()
    expect(field('name').matches(':disabled')).toBe(false)
  })

  it('keeps Cancel and the back link from leaving while the save is on its way, and gives them back when saving fails', async () => {
    let fail!: () => void
    vi.mocked(updateGroup).mockReturnValue(new Promise((_, reject) => (fail = () => reject(new ApiError(500, 'INTERNAL', 'broken')))))
    renderSettings()
    const link = (text: string) => [...container.querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === text)!
    for (const text of ['Скасувати', 'Кіноклуб']) expect(link(text).getAttribute('aria-disabled')).toBeNull()
    type(field('name'), 'Кіноклуб Поділ')
    await submit()
    for (const text of ['Скасувати', 'Кіноклуб']) {
      expect(link(text).getAttribute('aria-disabled')).toBe('true')
      expect(link(text).tabIndex).toBe(-1)
      act(() => link(text).click())
      expect(container.querySelector('#group-page')).toBeNull()
    }
    await act(async () => fail())
    for (const text of ['Скасувати', 'Кіноклуб']) expect(link(text).getAttribute('aria-disabled')).toBeNull()
    act(() => link('Кіноклуб').click())
    expect(container.querySelector('#group-page')).not.toBeNull()
  })
})
