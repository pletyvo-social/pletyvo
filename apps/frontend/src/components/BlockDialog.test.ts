import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { BlockDialog } from './BlockDialog'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = new Date('2026-12-18T12:00:00.000Z').getTime()
const DAY = 24 * 60 * 60 * 1000

let container: HTMLDivElement
let root: Root
const onSubmit = vi.fn(async (_input: { until: string; reason: string }) => {})
const onCancel = vi.fn()

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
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
  act(() => root.render(createElement(BlockDialog, { open: true, name: 'Olena', onSubmit, onCancel })))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  onSubmit.mockClear()
})

/** Types into a controlled field the way React notices. */
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const reason = () => container.querySelector('textarea')!
const submit = () => [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0]!
const choose = (label: string) =>
  act(() => [...container.querySelectorAll('label')].find((l) => l.textContent === label)!.click())

describe('BlockDialog', () => {
  it('keeps Block off with no reason, or one over 500 characters', () => {
    expect(submit().textContent).toBe('Block')
    expect(submit().disabled).toBe(true)
    type(reason(), 'x'.repeat(501))
    expect(submit().disabled).toBe(true)
    type(reason(), '   ')
    expect(submit().disabled).toBe(true)
    type(reason(), 'Spam in comments')
    expect(submit().disabled).toBe(false)
  })

  it('blocks for 7 days from now, with the reason', async () => {
    choose('7 days')
    type(reason(), '  Spam in comments ')
    await act(async () => submit().click())

    expect(onSubmit).toHaveBeenCalledWith({ until: new Date(NOW + 7 * DAY).toISOString(), reason: 'Spam in comments' })
  })

  it('says so, and sends nothing, for a date already past', async () => {
    choose('Until a date…')
    type(container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!, '2026-12-01T10:00')
    type(reason(), 'Spam')
    await act(async () => submit().click())

    expect(onSubmit).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Pick a time within the next 365 days.')
  })

  it("shows the server's answer when blocking fails", async () => {
    onSubmit.mockRejectedValueOnce(new Error('This person is banned. Lift the ban first.'))
    type(reason(), 'Spam')
    await act(async () => submit().click())

    expect(container.querySelector('[role="alert"]')!.textContent).not.toBe('')
  })
})
