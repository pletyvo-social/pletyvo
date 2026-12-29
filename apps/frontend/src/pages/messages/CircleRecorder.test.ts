import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { MessageComposer } from './MessageComposer'

/** What the camera was asked to do; `open` waits for `opens`. */
const camera = vi.hoisted(() => ({ calls: [] as string[], opens: Promise.resolve(), canSwitch: false, switched: Promise.resolve() }))
vi.mock('../../lib/messages/circleCamera', () => ({
  MAX_CIRCLE_SECONDS: 60,
  canRecordCircles: () => true,
  cameraProblem: () => 'failed',
  CircleCamera: class {
    facing = 'user'
    canSwitch = camera.canSwitch
    onLost = () => undefined
    switch = () => camera.switched
    open = () => camera.opens
    start = () => void camera.calls.push('start')
    stop = async () => {
      camera.calls.push('stop')
      return new File(['x'], 'video.mp4', { type: 'video/mp4; pletyvo-round=1' })
    }
    close = () => undefined
  },
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('CircleRecorder', () => {
  let host: HTMLDivElement
  let root: Root
  const onSend = vi.fn()

  beforeEach(async () => {
    camera.calls = []
    camera.opens = Promise.resolve()
    camera.canSwitch = false
    onSend.mockReset()
    vi.useFakeTimers()
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue()
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue()
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(createElement(MessageComposer, { conversationId: 'c', onSend })))
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const pointer = (type: string, clientX = 300, to: EventTarget = window) =>
    act(async () => void to.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX, button: 0 }), { pointerId: 7 })))
  const button = () => host.querySelector('[aria-label="Record a video message"]')!
  const recorder = () => host.querySelector('dialog')
  const words = () => recorder()?.textContent ?? ''

  it('records while held, and sends once let go', async () => {
    await pointer('pointerdown', 300, button())
    await wait(300)
    expect(camera.calls).toEqual(['start'])
    expect(words()).toContain('Slide left to cancel')
    await wait(2000)
    await pointer('pointerup')
    expect(camera.calls).toEqual(['start', 'stop'])
    expect(onSend).toHaveBeenCalledOnce()
    expect(recorder()).toBeNull()
  })

  it('is cancelled when let go far enough to the left, not when the finger came back', async () => {
    await pointer('pointerdown', 300, button())
    await wait(2300)
    await pointer('pointermove', 200)
    expect(words()).toContain('Let go to cancel')
    await pointer('pointermove', 290)
    expect(words()).toContain('Let go to send')
    await pointer('pointerup', 200)
    expect(onSend).not.toHaveBeenCalled()
    expect(recorder()).toBeNull()
  })

  it('opens with its buttons for a short press, or one that ends before the camera is there', async () => {
    let open = () => {}
    camera.opens = new Promise((resolve) => (open = resolve))
    await pointer('pointerdown', 300, button())
    await wait(300)
    await pointer('pointerup')
    await act(async () => open())
    expect(camera.calls).toEqual([])
    expect(words()).toContain('Record')
    expect(words()).not.toContain('Slide left')
  })

  it('keeps what it has, unsent, when the browser takes the finger away', async () => {
    await pointer('pointerdown', 300, button())
    await wait(2300)
    await pointer('pointercancel')
    expect(onSend).not.toHaveBeenCalled()
    expect(words()).toContain('interrupted at 0:02. Not sent yet')
  })

  it('sends no slip of the finger: the buttons come back, and it says why', async () => {
    await pointer('pointerdown', 300, button())
    await wait(700)
    await pointer('pointerup')
    expect(onSend).not.toHaveBeenCalled()
    expect(words()).toContain('Record')
    expect(words()).toContain('too short')
    expect(words()).not.toContain('Slide left')
  })

  it('opens from the keyboard too', async () => {
    await act(async () => (button() as HTMLElement).click())
    expect(words()).toContain('hold the camera button')
    expect(camera.calls).toEqual([])
  })

  describe('with its buttons', () => {
    const control = (label: string) => [...recorder()!.querySelectorAll('button')].find((button) => button.textContent === label)
    const click = (label: string) => act(async () => control(label)!.click())
    const main = () => recorder()!.querySelector<HTMLElement>('[data-main]')!
    /** Records `ms` with the main button, and ends it with a second press of the same. */
    async function record(ms: number) {
      await act(async () => (button() as HTMLElement).click())
      await act(async () => main().click())
      await wait(ms)
      await act(async () => main().click())
    }

    it('ends with the press that began it, and sends nothing before it was seen', async () => {
      await record(5000)
      expect(camera.calls).toEqual(['start', 'stop'])
      expect(words()).toContain('0:05, not sent yet')
      expect(onSend).not.toHaveBeenCalled()
      await wait(1000)
      await click('Send')
      expect(onSend).toHaveBeenCalledOnce()
    })

    it('takes a second press in a row for one', async () => {
      await record(5000)
      await act(async () => main().click())
      await click('Record again')
      expect(onSend).not.toHaveBeenCalled()
      expect(words()).toContain('0:05, not sent yet')
    })

    it('asks before a recording is given up for another', async () => {
      await record(5000)
      await wait(1000)
      await click('Record again')
      const question = recorder()!.querySelector('dialog')!
      expect(question.open).toBe(true)
      expect(words()).toContain('0:05, not sent yet')
      await act(async () => [...question.querySelectorAll('button')].at(-1)!.click())
      expect(words()).toContain('Up to 60 seconds')
      expect(document.activeElement).not.toBe(document.body)
    })

    it('opens again with the question when the browser closes it over a recording', async () => {
      await record(5000)
      await act(async () => {
        recorder()!.open = false
        recorder()!.dispatchEvent(new Event('close'))
      })
      expect(recorder()!.open).toBe(true)
      expect(recorder()!.querySelector('dialog')!.open).toBe(true)
    })

    it('keeps the recording when the other camera can not be had', async () => {
      camera.canSwitch = true
      for (const stopped of [true, false]) {
        let fail = () => {}
        camera.switched = new Promise((_, reject) => (fail = () => reject(new Error('gone'))))
        await act(async () => (button() as HTMLElement).click())
        await act(async () => main().click())
        await wait(5000)
        await act(async () => recorder()!.querySelector<HTMLElement>('[aria-label="Switch camera"]')!.click())
        if (stopped) await act(async () => main().click())
        await act(async () => fail())
        expect(words()).toContain(stopped ? '0:05, not sent yet' : 'interrupted at 0:05')
        expect(recorder()!.querySelector('[role="alert"]')).toBeNull()
        await wait(1000)
        await click('Send')
      }
      expect(onSend).toHaveBeenCalledTimes(2)
    })

    it('says that it ended by itself', async () => {
      await act(async () => (button() as HTMLElement).click())
      await act(async () => main().click())
      await wait(60_500)
      expect(words()).toContain('1:00, the longest it can be')
    })
  })
})
