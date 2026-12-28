import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitAboveKeyboard } from './fitAboveKeyboard'

/** The part of the page in view, as phones report it: the keyboard shrinks it and may move it down the page. */
class View extends EventTarget {
  height = 800
  offsetTop = 0
  scale = 1
  /** How far down the page that part is, when it isn't the page's own scrolling and `offsetTop` together. */
  pageTopTold: number | undefined
  get pageTop() {
    return this.pageTopTold ?? window.scrollY + this.offsetTop
  }
  change(to: Partial<Pick<View, 'height' | 'offsetTop' | 'scale' | 'pageTopTold'>>, event = 'resize') {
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
    vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, at + shift() - window.scrollY))
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ top: shift() ? `${shift()}px` : 'auto' }) as CSSStyleDeclaration)
    stop = fitAboveKeyboard(box)
  })
  afterEach(() => {
    stop()
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'visualViewport')
    Reflect.deleteProperty(document.documentElement, 'clientHeight')
    window.scrollY = 0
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

  it('counts the move once where the browser tells it as scrolling of the page too (Safari on iOS 27)', () => {
    // Measured on an iPhone: nothing to scroll, and still scrollY, offsetTop and pageTop are all 330.
    window.scrollY = 330
    view.change({ height: 384, offsetTop: 330, pageTopTold: 330 })
    expect(fitted()).toEqual(['330px', '384px'])
    view.change({}, 'scroll')
    expect(fitted()).toEqual(['330px', '384px'])
  })

  it('stays with the part in view on a page that was scrolled', () => {
    at = 68
    window.scrollY = 40
    view.change({ height: 464, offsetTop: 280 })
    expect(fitted()).toEqual(['252px', '464px'])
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
