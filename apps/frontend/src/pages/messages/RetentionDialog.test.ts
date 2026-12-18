import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { RetentionDialog } from './RetentionDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('RetentionDialog', () => {
  let host: HTMLDivElement
  let root: Root
  let onSave: ReturnType<typeof vi.fn<(value: string) => Promise<void>>>
  let onClose: ReturnType<typeof vi.fn<() => void>>

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    onSave = vi.fn<(value: string) => Promise<void>>()
    onClose = vi.fn<() => void>()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render(open: boolean, current: string) {
    act(() => root.render(createElement(RetentionDialog, { open, current, name: 'Тарас', remote: false, onSave, onClose })))
  }

  const radio = (value: string) => host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)
  const checked = () => host.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value
  const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!

  it('keeps showing the value picked when the chat changes its retention meanwhile', async () => {
    onSave.mockResolvedValue()
    render(true, '45m')
    // The other person changes it while the dialog is open.
    render(true, '1d')

    expect(checked()).toBe('45m')
    await act(async () => button('Save').click())
    expect(onSave).toHaveBeenCalledWith('45m')
  })

  it('leaves a later opening open when a save begun in an earlier one ends', async () => {
    let finish!: () => void
    onSave.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))
    render(true, '90d')
    act(() => radio('7d')!.click())
    act(() => button('Save').click())
    // Cancelled while saving, and opened again.
    act(() => button('Cancel').click())
    render(false, '90d')
    render(true, '90d')

    await act(async () => finish())

    // Only by the Cancel.
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
