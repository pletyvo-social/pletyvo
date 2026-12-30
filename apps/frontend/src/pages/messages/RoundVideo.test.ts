import { clearSession } from '@pletyvo/api-client/session'
import { isPlayed } from '@pletyvo/core/messages/played'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { attachmentBlob } from '../../lib/messages/attachmentCache'
import { setCorner, speaker } from '../../lib/messages/playback'
import { RoundVideo } from './RoundVideo'

vi.mock('../../lib/messages/attachmentCache', () => ({ attachmentBlob: vi.fn() }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const info = { width: 480, height: 480, seconds: 5, round: true }

describe('RoundVideo', () => {
  let host: HTMLDivElement
  let root: Root
  const playing = new Set<HTMLMediaElement>()

  beforeEach(() => {
    playing.clear()
    // What was played before is forgotten.
    clearSession()
    vi.mocked(attachmentBlob).mockReset().mockResolvedValue(new Blob(['x']))
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }))
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      playing.add(this)
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      playing.delete(this)
    })
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function show(...ids: string[]) {
    await render(ids.map((id) => ({ id })))
  }
  async function render(those: { id: string; mine?: boolean }[]) {
    const one = ({ id, mine = false }: { id: string; mine?: boolean }) =>
      createElement(RoundVideo, { key: id, chatPath: '/c', file: { id, ref: id, size: 1 }, fileRef: { id, key: 'k', name: 'v.mp4', type: 'video/mp4', size: 1 }, info, remote: false, messageId: id, mine, name: 'Olena' })
    await act(async () => root.render(createElement('div', { 'data-scroller': '' }, those.map(one))))
    await act(async () => undefined)
  }
  // Those of the circles themselves, without sound; the one with it is `speaker()`.
  const videos = () => [...host.querySelectorAll('video')].filter((video) => video !== speaker())
  const hasSound = () => buttons().findIndex((button) => button.contains(speaker()))
  const end = () => act(async () => void speaker().dispatchEvent(new Event('ended')))
  const buttons = () => [...host.querySelectorAll('button')]
  const labels = () => buttons().map((button) => button.getAttribute('aria-label'))
  const press = (i: number) => act(async () => buttons()[i].click())

  it('plays by itself without sound, over and over', async () => {
    await show('a')
    const [video] = videos()
    expect(playing.has(video)).toBe(true)
    expect([video.muted, video.loop]).toEqual([true, true])
    expect(labels()).toEqual(['Play the new video message with sound, 0:05'])
  })

  it('plays from the start with sound once pressed, waits when pressed again, and is quiet after its end', async () => {
    await show('a')
    const [video] = videos()
    video.currentTime = 3
    await press(0)
    expect(hasSound()).toBe(0)
    expect([speaker().muted, speaker().loop, playing.has(speaker())]).toEqual([false, false, true])
    // Under it, the quiet one waits at the same picture.
    expect([playing.has(video), video.currentTime]).toEqual([false, 0])
    expect(labels()).toEqual(['Pause the video message'])

    await press(0)
    expect(playing.has(speaker())).toBe(false)
    expect(labels()).toEqual(['Continue the video message'])
    speaker().currentTime = 2
    await press(0)
    // Goes on from where it was.
    expect(speaker().currentTime).toBe(2)
    expect(playing.has(speaker())).toBe(true)

    await end()
    expect(hasSound()).toBe(-1)
    expect([playing.has(speaker()), playing.has(video)]).toEqual([false, true])
  })

  it('has sound in one at a time', async () => {
    await show('a', 'b')
    await press(0)
    await press(1)
    expect(hasSound()).toBe(1)
    expect(videos().map((video) => playing.has(video))).toEqual([true, false])
  })

  it('goes on with the next one in the thread, and stops after the last', async () => {
    await show('a', 'b', 'c')
    await press(1)
    await end()
    expect(hasSound()).toBe(2)
    expect(playing.has(speaker())).toBe(true)
    await end()
    expect(hasSound()).toBe(-1)
  })

  it('takes the focus along to the next one, and stops with Escape', async () => {
    await show('a', 'b')
    buttons()[0].focus()
    await press(0)
    await end()
    expect(document.activeElement).toBe(buttons()[1])
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect([hasSound(), playing.has(speaker())]).toEqual([-1, false])
  })

  it('has a dot until it is played with sound, and none on what the person sent', async () => {
    const dots = () => videos().map((_, i) => labels()[i]!.includes('new'))
    await render([{ id: 'a' }, { id: 'b', mine: true }])
    expect(dots()).toEqual([true, false])
    await press(0)
    await act(async () => void speaker().dispatchEvent(new Event('playing')))
    await end()
    expect(dots()).toEqual([false, false])
    expect([isPlayed('a'), isPlayed('b')]).toEqual([true, false])
  })

  describe('scrolled away from', () => {
    const watched = new Map<Element, { half: boolean; tell: (is: boolean) => void }[]>()
    const corner = document.createElement('div')
    /** Scrolls the circle at `i` into view or out of it. */
    const see = (i: number, is: boolean) =>
      act(async () => {
        const box = host.firstElementChild!.children[i]
        for (const { half, tell } of watched.get(box)!) if (half) tell(is)
      })

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      watched.clear()
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          private readonly half: boolean
          private readonly then: (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void
          constructor(then: (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void, options: { threshold?: number }) {
            this.then = then
            this.half = options.threshold === 0.5
          }
          observe(element: Element) {
            // Of one mostly out of view a part still shows, as Safari and Firefox tell it.
            const tell = (is: boolean) => this.then([{ isIntersecting: is || this.half, intersectionRatio: is ? 0.75 : 0.25 }])
            watched.set(element, [...(watched.get(element) ?? []), { half: this.half, tell }])
            tell(true)
          }
          disconnect() {}
        },
      )
      Element.prototype.scrollIntoView = vi.fn()
      document.body.append(corner)
      setCorner(corner)
      await show('a', 'b')
      await press(0)
      await act(async () => vi.advanceTimersByTime(2000))
    })

    afterEach(() => {
      vi.useRealTimers()
      act(() => setCorner(null))
      corner.remove()
    })

    it('goes on in the corner, and back where it was once seen again', async () => {
      await see(0, false)
      expect(corner.contains(speaker())).toBe(true)
      expect(playing.has(speaker())).toBe(true)
      await act(async () => corner.querySelector('button')!.click())
      expect(playing.has(speaker())).toBe(false)
      await act(async () => corner.querySelector('button')!.click())
      await see(0, true)
      expect(corner.childElementCount).toBe(0)
      expect(hasSound()).toBe(0)
      expect(playing.has(speaker())).toBe(true)
    })

    it('goes on with the next one there, without scrolling to it', async () => {
      await see(0, false)
      await see(1, false)
      vi.mocked(Element.prototype.scrollIntoView).mockClear()
      await end()
      await act(async () => vi.advanceTimersByTime(2000))
      expect(corner.contains(speaker())).toBe(true)
      expect(labels()[1]).toBe('Pause the video message')
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
    })

    it('stops from the corner', async () => {
      await see(0, false)
      const close = corner.querySelector<HTMLElement>('[aria-label="Stop the video message"]')!
      close.focus()
      await act(async () => close.click())
      expect([corner.childElementCount, hasSound(), playing.has(speaker())]).toEqual([0, -1, false])
      // The keyboard goes on from the thread, where the person reads.
      expect(document.activeElement).toBe(host.firstElementChild)
    })

    it('lets go of a file far out of view, and asks for it again near it', async () => {
      await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
      const near = (is: boolean) =>
        act(async () => {
          for (const { half, tell } of watched.get(host.firstElementChild!.children[0])!) if (!half) tell(is)
        })
      await near(false)
      vi.mocked(attachmentBlob).mockReturnValue(new Promise(() => {}))
      await near(true)
      expect(videos()[0].hasAttribute('data-ready')).toBe(false)
    })

    it('says whose it is there, and leads back to its message', async () => {
      await see(0, false)
      expect(corner.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('Video message: Olena')
      vi.mocked(Element.prototype.scrollIntoView).mockClear()
      await act(async () => corner.querySelector<HTMLElement>('[aria-label="Go to the message: Olena"]')!.click())
      expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([host.firstElementChild!.children[0]])
    })

    it('does not follow into the corner when it was paused in the thread', async () => {
      await press(0)
      await see(0, false)
      expect(corner.childElementCount).toBe(0)
      expect(labels()[0]).toBe('Continue the video message')
    })

    it('keeps the focus of the keyboard with what plays', async () => {
      await see(0, false)
      await see(1, false)
      corner.querySelector('button')!.focus()
      await end()
      expect(document.activeElement).toBe(corner.querySelector('button'))
      await see(1, true)
      expect(document.activeElement).toBe(buttons()[1])
    })
  })

  it('says that the browser can not play one, and that it can be saved', async () => {
    await show('a')
    await act(async () => void videos()[0].dispatchEvent(new Event('error')))
    expect(labels()).toEqual(["This browser can't play this video. Save it to watch it in another app."])
    expect(host.querySelector('[role="alert"]')).toBeNull()
    await press(0)
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Save it')
    expect(hasSound()).toBe(-1)
  })

  it('gives the sound back when what it plays can not be decoded', async () => {
    await show('a')
    await press(0)
    await act(async () => void speaker().dispatchEvent(new Event('error')))
    expect(hasSound()).toBe(-1)
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("can't play")
  })

  it('stops as the page goes', async () => {
    await show('a')
    const [video] = videos()
    await press(0)
    await act(async () => root.render(null))
    for (const element of [video, speaker()]) {
      expect(playing.has(element)).toBe(false)
      expect(element.hasAttribute('src')).toBe(false)
    }
    // Shown again, it is quiet.
    await show('a')
    expect(hasSound()).toBe(-1)
  })

  it('neither loads nor plays by itself for who wants less motion', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
    await show('a', 'b')
    expect(attachmentBlob).not.toHaveBeenCalled()
    expect(playing.size).toBe(0)
    await press(0)
    expect(attachmentBlob).toHaveBeenCalledOnce()
    expect([hasSound(), playing.has(speaker())]).toEqual([0, true])
    // Nor does the next one follow.
    await end()
    expect([hasSound(), playing.size]).toEqual([-1, 0])
  })

  it('offers another try when it could not load, and says why to who pressed it', async () => {
    vi.mocked(attachmentBlob).mockRejectedValue(new TypeError('Failed to fetch'))
    await show('a')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(labels()).toEqual(['Load the video message again'])
    await press(0)
    expect(attachmentBlob).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('loads by itself once the network is back', async () => {
    vi.mocked(attachmentBlob).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await show('a')
    await act(async () => void window.dispatchEvent(new Event('online')))
    expect(attachmentBlob).toHaveBeenCalledTimes(2)
    expect(labels()).toEqual(['Play the new video message with sound, 0:05'])
  })
})
