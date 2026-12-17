import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Menu, type MenuItem } from './Menu'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Box = { top?: number; bottom?: number; left?: number; right?: number }

function rect({ top = 0, bottom = 0, left = 0, right = 0 }: Box): DOMRect {
  return { top, bottom, left, right, x: left, y: top, width: right - left, height: bottom - top, toJSON: () => ({}) }
}

describe('Menu', () => {
  let host: HTMLDivElement
  let root: Root
  const onSelect = vi.fn()
  const items: MenuItem[] = [
    { id: 'copy', label: 'Copy', icon: 'copy', onSelect },
    { id: 'delete', label: 'Delete', icon: 'trash', onSelect: vi.fn() },
  ]

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1000 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    onSelect.mockReset()
  })

  const list = () => host.querySelector<HTMLElement>('[role="menu"]')

  function render(props: { open?: boolean; onOpenChange?: (open: boolean) => void }) {
    act(() => root.render(createElement(Menu, { label: 'Actions', items, ...props })))
  }

  describe('opened from outside', () => {
    it('opens when open turns true, and focuses the first item', () => {
      render({ open: false, onOpenChange: vi.fn() })
      expect(list()).toBeNull()
      render({ open: true, onOpenChange: vi.fn() })
      expect(list()).not.toBeNull()
      expect(document.activeElement).toBe(host.querySelector('[role="menuitem"]'))
    })

    it('asks to close on an outside press', () => {
      const onOpenChange = vi.fn()
      render({ open: true, onOpenChange })
      act(() => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('asks to close when an item is chosen, and runs it', () => {
      const onOpenChange = vi.fn()
      render({ open: true, onOpenChange })
      act(() => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(onSelect).toHaveBeenCalledOnce()
    })

    it('asks to close on Escape', () => {
      const onOpenChange = vi.fn()
      render({ open: true, onOpenChange })
      act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })

    it('asks to open from its button, and stays as it is told', () => {
      const onOpenChange = vi.fn()
      render({ open: false, onOpenChange })
      act(() => host.querySelector<HTMLElement>('button[aria-haspopup="menu"]')!.click())
      expect(onOpenChange).toHaveBeenCalledWith(true)
      expect(list()).toBeNull()
    })
  })

  describe('where the list goes', () => {
    let wrapper: HTMLDivElement
    let boxes: { wrapper: Box; button: Box; list: Box }

    beforeEach(() => {
      wrapper = document.createElement('div')
      wrapper.style.overflowY = 'auto'
      host.append(wrapper)
      root = createRoot(wrapper)
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this === wrapper) return rect(boxes.wrapper)
        if (this.getAttribute('role') === 'menu') return rect(boxes.list)
        if (this.getAttribute('aria-haspopup') === 'menu') return rect(boxes.button)
        return rect({})
      })
    })

    const open = () => act(() => root.render(createElement(Menu, { label: 'Actions', items, open: true, onOpenChange: vi.fn() })))

    it('opens upward when there is no room below in its scrolling ancestor', () => {
      boxes = {
        wrapper: { top: 0, bottom: 300, left: 0, right: 800 },
        button: { top: 260, bottom: 284, left: 700, right: 724 },
        list: { top: 288, bottom: 400, left: 524, right: 724 },
      }
      open()
      expect(list()!.hasAttribute('data-up')).toBe(true)
    })

    it('stays below when it fits', () => {
      boxes = {
        wrapper: { top: 0, bottom: 300, left: 0, right: 800 },
        button: { top: 72, bottom: 96, left: 700, right: 724 },
        list: { top: 100, bottom: 212, left: 524, right: 724 },
      }
      open()
      expect(list()!.hasAttribute('data-up')).toBe(false)
    })

    it('stays below when there is no room above either', () => {
      boxes = {
        wrapper: { top: 0, bottom: 150, left: 0, right: 800 },
        button: { top: 60, bottom: 84, left: 700, right: 724 },
        list: { top: 88, bottom: 200, left: 524, right: 724 },
      }
      open()
      expect(list()!.hasAttribute('data-up')).toBe(false)
    })

    it('shifts to stay inside its scrolling ancestor', () => {
      boxes = {
        wrapper: { top: 0, bottom: 600, left: 300, right: 800 },
        button: { top: 100, bottom: 124, left: 426, right: 450 },
        list: { top: 128, bottom: 240, left: 250, right: 450 },
      }
      open()
      // jsdom writes `58px 0` back as `58px`.
      expect(list()!.style.translate.split(' ')[0]).toBe('58px')
    })
  })
})
