import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { PhotoViewer, type PhotoViewing } from './PhotoViewer'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const photos = [1, 2, 3].map((n) => ({
  url: `https://media.example.org/p${n}/full.webp`,
  smallUrl: `https://media.example.org/p${n}/small.webp`,
  width: 1600,
  height: 900,
}))

/** The viewer as a page holds it: open on `index`, following its own changes. */
function Viewer({ index }: { index: number }) {
  const [viewing, setViewing] = useState<PhotoViewing | null>({ photos, index })
  return createElement(PhotoViewer, { viewing, onChange: setViewing })
}

describe('PhotoViewer', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const render = (index: number) => act(() => root.render(createElement(Viewer, { index })))
  const dialog = () => host.querySelector('dialog')!
  const counter = () => host.querySelector('[aria-live]')?.textContent
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)

  it('gives focus to the other arrow when the one pressed goes at the last photo, so the arrow keys still work', () => {
    render(1)
    act(() => button('Next photo')!.focus())
    act(() => button('Next photo')!.click())
    expect(counter()).toBe('3 of 3')
    expect(button('Next photo')).toBeNull()
    expect(document.activeElement).toBe(button('Previous photo'))

    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(counter()).toBe('2 of 3')
  })

  it('counts where the finger lifts, not only where it last moved', () => {
    render(0)
    const frame = host.querySelector('[class*="frame"]')!
    const touch = (y: number) => ({ identifier: 1, target: frame, clientX: 100, clientY: y })
    const fire = (type: string, touches: object[], changedTouches: object[]) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { touches, changedTouches })
      frame.dispatchEvent(event)
    }
    act(() => {
      fire('touchstart', [touch(300)], [touch(300)])
      fire('touchmove', [touch(380)], [touch(380)])
      // Lifted 120 px down: past the 96 px that close, though the last move was at 80.
      fire('touchend', [], [touch(420)])
    })
    expect(dialog().open).toBe(false)
  })

  const picture = () => host.querySelector<HTMLElement>('[class*="picture"]')!
  const finger = (x: number, y: number, identifier = 1) => ({ identifier, clientX: x, clientY: y })
  /** Fingers on the picture: `touches` are those down after the event, `changed` those it is about. */
  const touch = (type: string, touches: object[], changed = touches) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { touches, changedTouches: changed })
    act(() => picture().querySelector('img')!.dispatchEvent(event))
  }
  const swipeLeft = () => {
    touch('touchstart', [finger(300, 300)])
    touch('touchmove', [finger(100, 300)])
    touch('touchend', [], [finger(100, 300)])
  }
  const doubleTap = () => {
    for (const _ of [1, 2]) {
      touch('touchstart', [finger(120, 200)])
      touch('touchend', [], [finger(120, 200)])
    }
  }

  it('zooms in on a double tap, moves the picture zoomed instead of turning the page, and zooms out on another', () => {
    render(0)
    doubleTap()
    // jsdom lays nothing out: no room to move, so the picture stays in the middle.
    expect(picture().style.transform).toMatch(/^translate\(0px(, 0px)?\) scale\(2\.5\)$/)

    swipeLeft()
    expect(counter()).toBe('1 of 3')

    doubleTap()
    expect(picture().style.transform).toBe('')
    swipeLeft()
    expect(counter()).toBe('2 of 3')
  })

  it('zooms with two fingers, and springs back whole when pinched smaller', () => {
    render(0)
    touch('touchstart', [finger(100, 300, 1), finger(200, 300, 2)])
    touch('touchmove', [finger(50, 300, 1), finger(250, 300, 2)])
    expect(picture().style.transform).toBe('translate(-150px, -300px) scale(2)')
    expect(picture().dataset.dragging).toBe('true')
    touch('touchend', [], [finger(50, 300, 1), finger(250, 300, 2)])
    // Let go, it comes back inside the edges.
    expect(picture().style.transform).toMatch(/^translate\(0px(, 0px)?\) scale\(2\)$/)
    expect(picture().dataset.dragging).toBe('false')

    touch('touchstart', [finger(50, 300, 1), finger(250, 300, 2)])
    touch('touchmove', [finger(140, 300, 1), finger(160, 300, 2)])
    touch('touchend', [], [finger(140, 300, 1), finger(160, 300, 2)])
    expect(picture().style.transform).toBe('')
    expect(dialog().open).toBe(true)
  })

  it('shows another photo whole, and the zoomed one whole again on coming back', () => {
    render(0)
    doubleTap()
    const key = (key: string) =>
      act(() => {
        dialog().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      })
    key('ArrowRight')
    expect(counter()).toBe('2 of 3')
    expect(picture().style.transform).toBe('')
    key('ArrowLeft')
    expect(picture().style.transform).toBe('')
  })

  it('offers a link to open the photo when its server will not hand it over for saving', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetch)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(0)
    expect(host.querySelector('[role="alert"]')).toBeNull()

    await act(async () => host.querySelector<HTMLAnchorElement>('a[aria-label="Download"]')!.click())
    expect(fetch).toHaveBeenCalledWith(photos[0].url, { mode: 'cors', credentials: 'omit' })
    expect(open).not.toHaveBeenCalled()
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("Couldn't save the photo.")
    const link = alert.querySelector('a')!
    expect(link.getAttribute('href')).toBe(photos[0].url)
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener')

    // Another photo isn't the one that failed.
    act(() => button('Next photo')!.click())
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
})
