import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const INSTANCE = {
  name: 'Pletyvo',
  domain: 'pletyvo.example',
  registrationOpen: true,
  captcha: null,
  push: null,
  video: { maxBytes: 1000, maxSeconds: 60 },
  rules: ['Be kind.'],
}

let container: HTMLDivElement
let root: Root

/** The card of a page just loaded: server info is asked for once a load, so its modules are new each time. */
async function render(answer: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(answer))
  vi.resetModules()
  await import('../test/platform')
  const { ServerRulesCard } = await import('./ServerRulesCard')
  await act(async () => root.render(createElement(ServerRulesCard)))
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('ServerRulesCard', () => {
  it('opens the rules for people who have joined', async () => {
    await render(async () => new Response(JSON.stringify(INSTANCE)))
    expect(container.textContent).toContain('pletyvo.example')
    await act(async () => container.querySelector<HTMLAnchorElement>('a[href="/rules"]')!.click())
    expect(document.querySelector('dialog[open] li')!.textContent).toBe('Be kind.')
  })

  it.each([
    ['has none', async () => new Response(JSON.stringify({ ...INSTANCE, rules: [] }))],
    ["can't be asked", () => Promise.reject(new Error('offline'))],
  ])('shows nothing when the server %s', async (_, answer) => {
    await render(answer)
    expect(container.textContent).toBe('')
  })
})
