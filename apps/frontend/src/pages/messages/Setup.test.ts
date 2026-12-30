import { type ConfirmReason, recoveryKeySaved, setUpMessages } from '@pletyvo/core/e2ee/account'
import type { Device } from '@pletyvo/core/e2ee/device'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { RecoveryKeyCard, TurnOnMessages } from './Setup'

vi.mock('@pletyvo/core/e2ee/account', () => ({
  loadE2ee: vi.fn(),
  recoverWith: vi.fn(),
  recoveryKeySaved: vi.fn(),
  setUpMessages: vi.fn(),
  startOver: vi.fn(),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.mocked(setUpMessages).mockReset().mockResolvedValue(undefined)
  vi.mocked(recoveryKeySaved).mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(element: ReturnType<typeof createElement>) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(element))
}

const text = () => container.textContent ?? ''
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined

describe('TurnOnMessages', () => {
  it('shows step 1 of 3 and four plain points', async () => {
    await render(createElement(TurnOnMessages))
    expect(text()).toContain('Step 1 of 3')
    expect(container.querySelectorAll('ul li')).toHaveLength(4)
    expect(text()).toContain('Post-quantum protection')
  })

  it('keeps the technical names in a closed "How it works"', async () => {
    await render(createElement(TurnOnMessages))
    const details = container.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('How it works')
    expect(details.textContent).toContain('ML-KEM-768')
    const outside = text().replace(details.textContent ?? '', '')
    expect(outside).not.toContain('ML-KEM')
  })

  it('turns messages on from the button', async () => {
    await render(createElement(TurnOnMessages))
    await act(async () => button('Turn on messages')!.click())
    expect(setUpMessages).toHaveBeenCalledOnce()
  })

  it('reads in Ukrainian', async () => {
    await i18n.changeLanguage('uk')
    await render(createElement(TurnOnMessages))
    expect(text()).toContain('Крок 1 з 3')
    expect(text()).toContain('Постквантовий захист')
    expect(text()).not.toContain('messages.')
  })
})

const groups = ['AB0C', 'DEF2', 'GH3J', 'K4MN', 'P5QR', 'S6TU', 'V7WX', 'Y8Z9', 'A0B1', 'C2D3', 'E4F5', 'G6H7', 'J8K9', 'M0N2']
const card = (reason: ConfirmReason) =>
  createElement(RecoveryKeyCard, {
    state: { status: 'confirm', device: {} as Device, recoveryKey: groups.join('-'), reason },
  })

function type(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** The two inputs of the check, each with the 0-based index of the group it asks for. */
function asked() {
  return [...container.querySelectorAll('input')].map((input) => ({
    input,
    index: Number(/\d+/.exec(input.labels?.[0]?.textContent ?? '')?.[0]) - 1,
  }))
}

async function submit() {
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

describe('RecoveryKeyCard', () => {
  it('shows step 2 of 3, where to keep the key, and the warning', async () => {
    await render(card('setup'))
    expect(text()).toContain('Step 2 of 3')
    expect(text()).toContain('password manager')
    expect(text()).toContain('On paper')
    expect(text()).toContain('Don’t show it to anyone')
  })

  it('counts steps of 2 when opened from Settings', async () => {
    await render(card('change'))
    expect(text()).toContain('Step 1 of 2')
    await act(async () => button('I’ve saved it')!.click())
    expect(text()).toContain('Step 2 of 2')
  })

  it('checks with a grid of 14 slots, two of them to type, the rest hidden', async () => {
    await render(card('setup'))
    await act(async () => button('I’ve saved it')!.click())
    expect(text()).toContain('Step 3 of 3')
    expect(text()).toContain('Check your key')
    expect(container.querySelectorAll('[data-slot]')).toHaveLength(14)
    const fields = asked()
    expect(fields).toHaveLength(2)
    for (const { index } of fields) expect(index).toBeGreaterThanOrEqual(0)
    const hidden = groups.filter((_, i) => !fields.some((f) => f.index === i))
    for (const group of hidden) expect(text()).not.toContain(group)
  })

  it("doesn't confirm wrong groups", async () => {
    await render(card('setup'))
    await act(async () => button('I’ve saved it')!.click())
    for (const { input } of asked()) type(input, 'ZZZZ')
    await submit()
    expect(text()).toContain('That doesn’t match')
    expect(recoveryKeySaved).not.toHaveBeenCalled()
  })

  it('ties the mismatch message to both fields', async () => {
    await render(card('setup'))
    await act(async () => button('I’ve saved it')!.click())
    for (const { input } of asked()) type(input, 'ZZZZ')
    await submit()
    for (const { input } of asked()) {
      expect(input.getAttribute('aria-invalid')).toBe('true')
      const described = document.getElementById(input.getAttribute('aria-describedby') ?? '')
      expect(described?.textContent).toContain('That doesn’t match')
    }
  })

  it('confirms the right groups, whatever their case, spaces and lookalikes', async () => {
    await render(card('setup'))
    await act(async () => button('I’ve saved it')!.click())
    for (const { input, index } of asked()) {
      const group = groups[index].toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l')
      type(input, `${group.slice(0, 2)} ${group.slice(2)}`)
    }
    await submit()
    expect(recoveryKeySaved).toHaveBeenCalledOnce()
  })

  it('shows the key again from the check', async () => {
    await render(card('setup'))
    await act(async () => button('I’ve saved it')!.click())
    await act(async () => button('Show the key again')!.click())
    for (const group of groups) expect(text()).toContain(group)
  })
})
