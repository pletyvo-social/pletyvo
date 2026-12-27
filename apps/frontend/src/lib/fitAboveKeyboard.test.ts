import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitAboveKeyboard } from './fitAboveKeyboard'

/** The part of the page in view, as phones report it: the keyboard shrinks it and may move it down the page. */
class View extends EventTarget {
  height = 800
  offsetTop = 0
  scale = 1
  change(to: Partial<Pick<View, 'height' | 'offsetTop' | 'scale'>>, event = 'resize') {
    Object.assign(this, to)
    this.dispatchEvent(new Event(event))
  }
}

describe('fitAboveKeyboard', () => {
  let view: View
  let box: HTMLElement
  let stop: () => void
  /** Where the box is in the page when nothing moves it. */
  let at: number
  const fitted = () =>
    box.hasAttribute('data-keyboard') ? [box.style.getPropertyValue('--visible-shift'), box.style.getPropertyValue('--visible-h')] : null

  const shift = () => parseFloat(box.style.getPropertyValue('--visible-shift')) || 0

  beforeEach(() => {
    view = new View()
    Object.defineProperty(window, 'visualViewport', { value: view, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 800, configurable: true })
    at = 0
    box = document.createElement('div')
    // Moved as its styles move it (Messages.module.css).
    vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, at + shift()))
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ top: shift() ? `${shift()}px` : 'auto' }) as CSSStyleDeclaration)
    stop = fitAboveKeyboard(box)
  })
  afterEach(() => {
    stop()
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'visualViewport')
    Reflect.deleteProperty(document.documentElement, 'clientHeight')
  })

  it('gives the box the part of the page above the keyboard, and lets go once it closes', () => {
    expect(fitted()).toBeNull()
    view.change({ height: 464, offsetTop: 280 })
    expect(fitted()).toEqual(['280px', '464px'])
    view.change({ height: 800, offsetTop: 0 })
    expect(fitted()).toBeNull()
    expect(box.getAttribute('style') ?? '').toBe('')
  })

  it('follows that part as the browser moves it', () => {
    view.change({ height: 464, offsetTop: 280 })
    view.change({ offsetTop: 0 }, 'scroll')
    expect(fitted()).toEqual(['0px', '464px'])
  })

  it('moves a box that starts lower in the page by the difference, however often it is told', () => {
    at = 68
    view.change({ height: 464, offsetTop: 280 })
    expect(fitted()).toEqual(['212px', '464px'])
    view.change({}, 'scroll')
    expect(fitted()).toEqual(['212px', '464px'])
    view.change({ offsetTop: 0 }, 'scroll')
    expect(fitted()).toEqual(['-68px', '464px'])
  })

  it("takes neither the browser's own bars nor zooming in for a keyboard", () => {
    view.change({ height: 700 })
    expect(fitted()).toBeNull()
    view.change({ height: 400, scale: 2 })
    expect(fitted()).toBeNull()
  })

  it('leaves nothing behind when stopped', () => {
    view.change({ height: 464 })
    stop()
    expect(fitted()).toBeNull()
    view.change({ height: 400 })
    expect(fitted()).toBeNull()
  })

  it('does nothing in a browser that does not tell', () => {
    Reflect.deleteProperty(window, 'visualViewport')
    expect(() => fitAboveKeyboard(box)()).not.toThrow()
  })
})
