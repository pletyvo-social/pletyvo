import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Menu, type MenuEntry, type MenuItem } from './Menu'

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

    it('gives the focus back to its button when an item is chosen', () => {
      act(() => root.render(createElement(Menu, { label: 'Actions', items })))
      const trigger = host.querySelector<HTMLElement>('button[aria-haspopup="menu"]')!
      act(() => trigger.click())
      act(() => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
      expect(onSelect).toHaveBeenCalledOnce()
      expect(document.activeElement).toBe(trigger)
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

    it('fits a list with room on neither side into the roomier one, below', () => {
      boxes = {
        wrapper: { top: 0, bottom: 150, left: 0, right: 800 },
        button: { top: 60, bottom: 84, left: 700, right: 724 },
        list: { top: 88, bottom: 200, left: 524, right: 724 },
      }
      open()
      expect(list()!.hasAttribute('data-up')).toBe(false)
      // 150 - 8 - 88: what is left below.
      expect(list()!.style.maxHeight).toBe('54px')
    })

    it('fits a list with room on neither side into the roomier one, above', () => {
      boxes = {
        wrapper: { top: 0, bottom: 150, left: 0, right: 800 },
        button: { top: 90, bottom: 114, left: 700, right: 724 },
        list: { top: 118, bottom: 230, left: 524, right: 724 },
      }
      open()
      expect(list()!.hasAttribute('data-up')).toBe(true)
      // 90 - 4 - 8: what is left above.
      expect(list()!.style.maxHeight).toBe('78px')
    })

    describe('opened at a point', () => {
      const openAt = (at: { x: number; y: number }, onOpenChange = vi.fn()) =>
        act(() => root.render(createElement(Menu, { label: 'Actions', items, open: true, onOpenChange, at })))

      beforeEach(() => {
        // Only the list's size counts here: 200 by 112, in a window of 1000 by 800.
        boxes = { wrapper: {}, button: {}, list: { top: 0, bottom: 112, left: 0, right: 200 } }
      })

      it('opens where it was asked', () => {
        openAt({ x: 100, y: 200 })
        expect(list()!.style.position).toBe('fixed')
        expect(list()!.style.left).toBe('100px')
        expect(list()!.style.top).toBe('200px')
      })

      it('opens upward from a point near the bottom of the window', () => {
        openAt({ x: 100, y: 750 })
        expect(list()!.style.top).toBe('638px')
      })

      it('stays inside the window near its right edge', () => {
        openAt({ x: 950, y: 100 })
        expect(list()!.style.left).toBe('792px')
      })

      it('asks to close when the page under it scrolls', () => {
        const onOpenChange = vi.fn()
        openAt({ x: 100, y: 200 }, onOpenChange)
        act(() => wrapper.dispatchEvent(new Event('scroll')))
        expect(onOpenChange).toHaveBeenCalledWith(false)
      })
    })

    describe('with an on-screen keyboard open', () => {
      let field: HTMLTextAreaElement

      /** What Safari on iOS 27 tells with its keyboard open: `clientY` counts from the part in view, `position: fixed` from 330 above it. */
      beforeEach(() => {
        const view = Object.assign(new EventTarget(), { height: 384, offsetTop: 330, pageTop: 330, scale: 1 })
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: view })
        window.scrollY = 330
        field = document.createElement('textarea')
        document.body.append(field)
        field.focus()
        boxes = { wrapper: {}, button: {}, list: { top: 0, bottom: 112, left: 0, right: 200 } }
        vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
          if (this === wrapper) return rect(boxes.wrapper)
          if (this.getAttribute('aria-haspopup') === 'menu') return rect(boxes.button)
          if (this.getAttribute('role') !== 'menu') return rect({})
          const fixed = parseFloat((this as HTMLElement).style.top) - 330
          return (this as HTMLElement).style.position === 'fixed' ? rect({ top: fixed, bottom: fixed + 112, right: 200 }) : rect(boxes.list)
        })
      })

      afterEach(() => {
        field.remove()
        window.scrollY = 0
        Reflect.deleteProperty(window, 'visualViewport')
      })

      const openAt = (at: { x: number; y: number }) =>
        act(() => root.render(createElement(Menu, { label: 'Actions', items, open: true, onOpenChange: vi.fn(), at })))
      const shownAt = () => list()!.getBoundingClientRect().top

      it('leaves the focus to the field, so the keyboard stays open', () => {
        openAt({ x: 100, y: 200 })
        expect(document.activeElement).toBe(field)
        act(() => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
        expect(onSelect).toHaveBeenCalledOnce()
        expect(document.activeElement).toBe(field)
      })

      it('takes no focus from the field by a press on its button or in its list', () => {
        openAt({ x: 100, y: 200 })
        for (const pressed of host.querySelectorAll('button')) {
          const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
          act(() => void pressed.dispatchEvent(press))
          expect(press.defaultPrevented).toBe(true)
        }
        expect.assertions(3)
      })

      it('opens where it was asked, wherever the browser counts a fixed place from', () => {
        openAt({ x: 100, y: 200 })
        expect(shownAt()).toBe(200)
      })

      it('opens upward from a point near the keyboard', () => {
        openAt({ x: 100, y: 285 })
        expect(shownAt()).toBe(285 - 112)
      })

      it('opens upward from a button near the keyboard', () => {
        boxes = {
          wrapper: { top: 0, bottom: 800, left: 0, right: 800 },
          button: { top: 274, bottom: 298, left: 700, right: 724 },
          list: { top: 302, bottom: 414, left: 524, right: 724 },
        }
        open()
        expect(list()!.hasAttribute('data-up')).toBe(true)
      })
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

  describe('with a separator', () => {
    const entries: MenuEntry[] = [
      { id: 'copy', label: 'Copy', icon: 'copy', onSelect },
      { id: 'sep', separator: true },
      { id: 'delete', label: 'Delete', icon: 'trash', onSelect: vi.fn() },
    ]

    it('a separator is not a menu item and arrow keys skip it', () => {
      act(() => root.render(createElement(Menu, { label: 'Actions', items: entries, open: true, onOpenChange: vi.fn() })))
      const separators = host.querySelectorAll('[role="separator"]')
      const menuItems = [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      expect(separators).toHaveLength(1)
      expect(menuItems.map((item) => item.textContent)).toEqual(['Copy', 'Delete'])

      expect(document.activeElement).toBe(menuItems[0])
      act(() => list()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
      expect(document.activeElement).toBe(menuItems[1])
    })
  })

  describe('with something on top', () => {
    const top = createElement('div', { role: 'group', 'aria-label': 'Reactions' }, [
      createElement('button', { key: 'a', type: 'button' }, '👍'),
      createElement('button', { key: 'b', type: 'button' }, '🔥'),
      createElement('input', { key: 'c', type: 'search', 'aria-label': 'Search' }),
    ])

    it('shows it first, and the arrow keys go through its buttons before the items', () => {
      act(() => root.render(createElement(Menu, { label: 'Actions', items, top, open: true, onOpenChange: vi.fn() })))
      const [first, second] = [...list()!.querySelectorAll<HTMLElement>('li [role="group"] button')]
      expect(list()!.firstElementChild!.contains(first)).toBe(true)
      expect(document.activeElement).toBe(first)
      const down = () => act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
      down()
      expect(document.activeElement).toBe(second)
      down()
      expect(document.activeElement).toBe(host.querySelector('[role="menuitem"]'))
    })

    it('leaves the arrow keys to a field in it', () => {
      act(() => root.render(createElement(Menu, { label: 'Actions', items, top, open: true, onOpenChange: vi.fn() })))
      const field = list()!.querySelector<HTMLInputElement>('input')!
      act(() => field.focus())
      act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
      expect(document.activeElement).toBe(field)
    })
  })
})
