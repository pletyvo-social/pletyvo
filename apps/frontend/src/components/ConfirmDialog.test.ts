import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { ConfirmDialog } from './ConfirmDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('ConfirmDialog', () => {
  let host: HTMLDivElement
  let root: Root
  let opener: HTMLButtonElement

  beforeEach(() => {
    // jsdom has no modal dialogs, nor their focusing steps.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    opener = document.createElement('button')
    document.body.append(opener)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    opener.remove()
  })

  function render(open: boolean) {
    const body = createElement('p', { tabIndex: 0 }, 'https://example.org/a')
    act(() =>
      root.render(createElement(ConfirmDialog, { open, title: 'Open this link?', confirmLabel: 'Open', onConfirm: vi.fn(), onCancel: vi.fn() }, body)),
    )
  }

  it('gives Cancel the focus each time it opens, before anything in its body', () => {
    render(false)
    opener.focus()
    render(true)
    expect(document.activeElement?.textContent).toBe('Cancel')
  })
})
