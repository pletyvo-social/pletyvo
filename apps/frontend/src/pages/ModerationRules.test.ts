import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { setRulesDraft } from '../lib/rulesDraft'
import { clearSession, signedIn } from '../lib/session'
import { tokenFor } from '../test/session'
import { ModerationRules } from './ModerationRules'

/** What holds off the app's reload for a new version. */
const { holds } = vi.hoisted(() => ({ holds: [] as (() => boolean)[] }))
vi.mock('../lib/appUpdate', async (original) => ({
  ...(await original<typeof import('../lib/appUpdate')>()),
  holdUpdates: (hold: () => boolean) => void holds.push(hold),
}))
const updatesHeld = () => holds.some((hold) => hold())

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ADMIN = '0193a1c2-7d4e-7000-8000-000000000009'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

let container: HTMLDivElement
let root: Root
let published: string[]
let put: (rules: string[]) => Response | Promise<Response>
const sent: string[][] = []
const fetch = vi.fn(async (_url: string, init: RequestInit) => {
  if (init.method !== 'PUT') return json({ rules: published })
  const { rules } = JSON.parse(init.body as string) as { rules: string[] }
  sent.push(rules)
  return put(rules)
})

const render = () => act(async () => root.render(createElement(ModerationRules)))
/** Another page of the app in its place. */
const leave = () => act(async () => root.render(null))

beforeEach(async () => {
  await i18n.changeLanguage('en')
  signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
  published = ['Be kind.', 'No spam.']
  put = (rules) => json({ rules })
  sent.length = 0
  vi.stubGlobal('fetch', fetch)
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setRulesDraft(null)
  clearSession()
  vi.unstubAllGlobals()
})

const field = () => container.querySelector('textarea')!
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
const preview = () => [...container.querySelectorAll('li')].map((li) => li.textContent)
const save = () => act(async () => container.querySelector('form')!.requestSubmit())
const off = (label: string) => button(label)!.getAttribute('aria-disabled') === 'true'
const dialog = () => container.querySelector('dialog[open]')
const asksBeforeLeaving = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

describe('ModerationRules', () => {
  it('shows the published rules a line each, with nothing to save', async () => {
    await render()
    expect(field().value).toBe('Be kind.\nNo spam.')
    expect(preview()).toEqual(published)
    expect(container.textContent).toContain('How people see them')
    expect(off('Save')).toBe(true)
    expect(button('Undo changes')).toBeUndefined()
  })

  it('previews and saves what is typed, without the numbers', async () => {
    await render()
    await type('1. Be kind.\n\n2. No ads.')
    expect(preview()).toEqual(['Be kind.', 'No ads.'])
    expect(container.textContent).toContain('You have unsaved changes')
    expect(container.textContent).toContain('How people will see them')
    expect(asksBeforeLeaving()).toBe(true)
    await save()
    expect(sent).toEqual([['Be kind.', 'No ads.']])
    expect(field().value).toBe('Be kind.\nNo ads.')
    expect(container.textContent).toContain('Rules saved.')
    expect(off('Save')).toBe(true)
    expect(asksBeforeLeaving()).toBe(false)
  })

  it('says which rule is too long, and that there are too many, and saves neither', async () => {
    await render()
    await type(`Fine.\n${'a'.repeat(501)}`)
    expect(container.textContent).toContain('Rule 2 is too long: 501 of 500 characters.')
    expect(off('Save')).toBe(true)
    await save()
    // The field, with the message tied to it, rather than nothing at all.
    expect(document.activeElement).toBe(field())
    await type(Array.from({ length: 31 }, (_, i) => `Rule ${i}`).join('\n'))
    expect(container.textContent).toContain('At most 30 rules; there are 31.')
    await save()
    expect(sent).toEqual([])
  })

  it('reads an invalid text out once the typing stops, not at every letter', async () => {
    vi.useFakeTimers()
    try {
      await render()
      const message = 'Rule 1 is too long: 501 of 500 characters.'
      const readOut = () => [...container.querySelectorAll('[role="status"]')].some((region) => region.textContent === message)
      await type('a'.repeat(501))
      expect(readOut()).toBe(false)
      await act(async () => vi.advanceTimersByTime(1000))
      expect(readOut()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks before taking every rule down, then does it', async () => {
    await render()
    await type('')
    expect(container.textContent).toContain('No rules: people sign up without accepting any.')
    await save()
    expect(dialog()!.textContent).toContain('Remove all rules?')
    await act(async () => dialog()!.querySelector<HTMLButtonElement>('button:first-child')!.click())
    expect(dialog()).toBeNull()
    expect(sent).toEqual([])
    await save()
    await act(async () => dialog()!.querySelector<HTMLButtonElement>('button:last-child')!.click())
    expect(sent).toEqual([[]])
  })

  it('keeps what was typed when the server refuses it', async () => {
    await render()
    put = () => json({ statusCode: 403, errorCode: 'ADMIN_ONLY', message: 'Only administrators can do this.' }, 403)
    await type('New.')
    await save()
    expect(container.textContent).toContain('Only administrators can do this.')
    expect(field().value).toBe('New.')
  })

  it('keeps a draft while the rest of the app is open, and asks before the page is closed there', async () => {
    await render()
    await type('New.')
    await leave()
    expect(asksBeforeLeaving()).toBe(true)
    expect(updatesHeld()).toBe(true)
    await render()
    expect(field().value).toBe('New.')
    expect(container.textContent).toContain('You have unsaved changes')
  })

  it('goes on saving while another page is open, and shows it on the way back', async () => {
    let answer: (response: Response) => void = () => undefined
    put = () => new Promise((resolve) => (answer = resolve))
    await render()
    await type('First edit.')
    await save()
    await leave()
    await render()
    // Nothing typed now could be lost to the save, or race it.
    expect(field().value).toBe('First edit.')
    expect(field().readOnly).toBe(true)
    expect(container.textContent).toContain('Saving…')
    await save()
    expect(sent).toEqual([['First edit.']])
    // The page read the rules before they were saved.
    await act(async () => answer(json({ rules: ['First edit.'] })))
    expect(field().value).toBe('First edit.')
    expect(field().readOnly).toBe(false)
    expect(container.textContent).toContain('Rules saved.')
    expect(asksBeforeLeaving()).toBe(false)
    await type('Second edit.')
    expect(container.textContent).toContain('You have unsaved changes')
  })

  it('shows the published rules, not those of an earlier save, once the page is opened again', async () => {
    await render()
    await type('Mine.')
    await save()
    await leave()
    published = ["Another administrator's."]
    await render()
    expect(field().value).toBe("Another administrator's.")
    expect(container.textContent).not.toContain('Rules saved.')
  })

  it('tells of a save refused while another page was open', async () => {
    let answer: (response: Response) => void = () => undefined
    put = () => new Promise((resolve) => (answer = resolve))
    await render()
    await type('New.')
    await save()
    await leave()
    await act(async () => answer(json({ statusCode: 403, errorCode: 'ADMIN_ONLY', message: 'Only for administrators.' }, 403)))
    await render()
    expect(field().value).toBe('New.')
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Only for administrators.')
  })

  it("leaves the next person's draft alone when a save from before the sign-out ends", async () => {
    let answer: (response: Response) => void = () => undefined
    put = () => new Promise((resolve) => (answer = resolve))
    await render()
    await type('Before.')
    await save()
    // Signing out closes the page (RequireSession).
    act(() => clearSession())
    await leave()
    signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
    await render()
    await type('After.')
    await act(async () => answer(json({ rules: ['Before.'] })))
    expect(field().value).toBe('After.')
    expect(asksBeforeLeaving()).toBe(true)
  })

  it('has nothing to save in rules just loaded, whatever they begin with', async () => {
    published = ['- Published through the API.']
    await render()
    expect(preview()).toEqual(published)
    expect(off('Save')).toBe(true)
  })

  it("doesn't leave a draft to whoever signs in next", async () => {
    await render()
    await type('New.')
    await leave()
    act(() => clearSession())
    expect(asksBeforeLeaving()).toBe(false)
    signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
    await render()
    expect(field().value).toBe('Be kind.\nNo spam.')
  })

  it('keeps the focus on the page: on Save after saving, in the field after undoing with the keyboard', async () => {
    await render()
    await type('New.')
    button('Save')!.focus()
    await save()
    expect(document.activeElement).toBe(button('Save'))
    expect(button('Save')!.disabled).toBe(false)
    await type('Newer.')
    // As the keyboard presses it: a click with no pointer (`detail` 0).
    await act(async () => button('Undo changes')!.click())
    expect(document.activeElement).toBe(field())
  })

  it('goes back to the published rules', async () => {
    await render()
    await type('New.')
    await act(async () => button('Undo changes')!.click())
    expect(field().value).toBe('Be kind.\nNo spam.')
    expect(off('Save')).toBe(true)
  })
})
