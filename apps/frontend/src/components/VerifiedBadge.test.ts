import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { VerifiedBadge } from './VerifiedBadge'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('VerifiedBadge', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    await i18n.changeLanguage('uk')
    host = document.createElement('div')
    document.body.append(host, document.createElement('p'))
    root = createRoot(host)
    act(() => root.render(createElement(VerifiedBadge, { server: 'pletyvo.net.ua' })))
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
  })

  const button = () => host.querySelector('button')!
  const tip = () => host.querySelector<HTMLElement>('[role="tooltip"]')!

  it('names the mark and describes it with the server that verified the person', () => {
    expect(button().getAttribute('aria-label')).toBe('Верифікований користувач')
    expect(button().getAttribute('aria-describedby')).toBe(tip().id)
    expect(tip().textContent).toBe('Верифікований користувач, підтверджений адміністрацією сервера pletyvo.net.ua')
    expect(tip().dataset.open).toBe('false')
  })

  it('opens on keyboard focus and closes on Escape', () => {
    act(() => button().focus())
    expect(tip().dataset.open).toBe('true')
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(tip().dataset.open).toBe('false')
  })

  it('opens on a tap and closes on a tap elsewhere', () => {
    act(() => button().click())
    expect(tip().dataset.open).toBe('true')
    act(() => {
      document.querySelector('p')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(tip().dataset.open).toBe('false')
  })

  it('speaks English too', async () => {
    await act(() => i18n.changeLanguage('en'))
    expect(tip().textContent).toBe('Verified user, confirmed by the administrators of pletyvo.net.ua')
  })
})
