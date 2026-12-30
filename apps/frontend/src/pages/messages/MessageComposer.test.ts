import { clearSession } from '@pletyvo/api-client/session'
import { readVideo, type VideoFacts } from '@pletyvo/core/messages/video'
import { MAX_ATTACHMENTS, MAX_FILE_BYTES } from '@pletyvo/e2ee'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { readHeic } from '../../lib/heic'
import { heic, jpeg } from '../../test/pictures'
import { MessageComposer } from './MessageComposer'

vi.mock('@pletyvo/core/messages/video', async (original) => ({ ...(await original<object>()), readVideo: vi.fn() }))
vi.mock('../../lib/heic', async (original) => ({ ...(await original<object>()), readHeic: vi.fn() }))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const picture = (name = 'image.png') => new File([new Uint8Array(8)], name, { type: 'image/png' })

describe('MessageComposer paste', () => {
  let host: HTMLDivElement
  let root: Root
  let onSend: ReturnType<typeof vi.fn<(text: string, files: File[]) => void>>
  // A conversation of its own for each test: drafts outlive the field.
  let chat = 0
  const conversationId = () => `c${chat}`

  beforeEach(() => {
    chat++
    onSend = vi.fn<(text: string, files: File[]) => void>()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render(props: { noFilesReason?: string; disabledReason?: string; conversationId?: string } = {}) {
    const id = props.conversationId ?? conversationId()
    act(() => root.render(createElement(MessageComposer, { key: id, onSend, ...props, conversationId: id })))
  }

  const field = () => host.querySelector('textarea')!
  const chips = () => [...host.querySelectorAll('li')].map((li) => li.querySelector('span')?.textContent)

  /** Pastes `files` into the field; whether nothing prevented the browser's own paste. */
  function paste(files: File[]): boolean {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { files, getData: () => '' } })
    let notPrevented = true
    act(() => {
      notPrevented = field().dispatchEvent(event)
    })
    return notPrevented
  }

  it('leaves focus in the field when the send button is pressed, so a phone keeps its keyboard', () => {
    render()
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    paste([picture()])
    act(() => void host.querySelector('button[type="submit"]')!.dispatchEvent(press))
    expect(press.defaultPrevented).toBe(true)
  })

  function type(text: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('keeps what is not sent for when the conversation is opened again, and only there', () => {
    render()
    type('Half a thought')
    paste([picture('shot.png')])
    render({ conversationId: 'another' })
    expect(field().value).toBe('')
    expect(chips()).toEqual([])
    render()
    expect(field().value).toBe('Half a thought')
    expect(chips()).toEqual(['shot.png'])
  })

  it('keeps the emoji panel of a phone open until a tap outside it is over, so the tap reaches what it was meant for', () => {
    vi.stubGlobal('innerWidth', 402)
    render()
    type('Hello')
    const panel = () => host.querySelector('[data-sticker-dock] [role="dialog"]')
    act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    expect(panel()).not.toBeNull()
    const send = host.querySelector<HTMLButtonElement>('button[type="submit"]')!
    // Closed here already, the field and its buttons would move from under the finger.
    act(() => void send.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    expect(panel()).not.toBeNull()
    act(() => send.click())
    expect(onSend).toHaveBeenCalledWith('Hello', [])
    expect(panel()).toBeNull()
    vi.unstubAllGlobals()
  })

  it('keeps the focus in the search of the emoji panel of a phone when something in the panel is pressed', () => {
    vi.stubGlobal('innerWidth', 402)
    render()
    act(() => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    const press = (element: Element) => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      act(() => void element.dispatchEvent(event))
      return event
    }
    const panel = host.querySelector('[data-sticker-dock] [role="dialog"]')!
    // Without the focus the tabs come back, and what was pressed moves from under the finger.
    expect(press(panel.querySelector('button')!).defaultPrevented).toBe(true)
    expect(press(panel.querySelector('input')!).defaultPrevented).toBe(false)
    vi.unstubAllGlobals()
  })

  it('has the caret after the draft when the conversation is opened again, so an emoji goes after it', () => {
    render()
    type('Hello')
    act(() => root.render(null))
    render()
    expect(field().value).toBe('Hello')
    expect([field().selectionStart, field().selectionEnd]).toEqual([5, 5])
  })

  it('keeps nothing of what was sent', () => {
    render()
    type('Hello')
    act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    render({ conversationId: 'another' })
    render()
    expect(field().value).toBe('')
  })

  it('adds a HEIC photo to the draft when the conversation was left while it was prepared', async () => {
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render()
    paste([heic()])
    render({ conversationId: 'another' })
    await act(async () => finish(jpeg('IMG_1.jpg')))
    expect(chips()).toEqual([])
    render()
    expect(chips()).toEqual(['IMG_1.jpg'])
  })

  it('adds what is picked after coming back to the conversation after the photo still being prepared', async () => {
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render()
    paste([heic()])
    render({ conversationId: 'another' })
    render()
    await act(async () => void paste([picture('later.png')]))
    expect(chips()).toEqual([])
    await act(async () => finish(jpeg('IMG_1.jpg')))
    expect(chips()).toEqual(['IMG_1.jpg', 'later.png'])
  })

  it('says a photo did not fit in the field shown when it is ready, not the one it was picked in', async () => {
    const large = Object.defineProperty(jpeg('IMG_1.jpg'), 'size', { value: MAX_FILE_BYTES + 1 })
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render()
    paste([heic()])
    render({ conversationId: 'another' })
    render()
    await act(async () => finish(large))
    expect(chips()).toEqual([])
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('drops a photo that is ready only after the person signed out', async () => {
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render()
    paste([heic()])
    act(() => clearSession())
    await act(async () => finish(jpeg('IMG_1.jpg')))
    expect(chips()).toEqual([])
  })

  it('attaches a pasted picture, and sends it', () => {
    render()
    const shot = picture('shot.png')
    expect(paste([shot])).toBe(false)
    expect(chips()).toEqual(['shot.png'])
    act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(onSend).toHaveBeenCalledWith('', [shot])
  })

  it('sends a HEIC photo as a JPEG, once it is ready', async () => {
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render()
    const send = host.querySelector<HTMLButtonElement>('button[type="submit"]')!
    const [shot, made] = [picture('shot.png'), jpeg('IMG_1.jpg')]
    paste([shot])
    paste([heic()])
    expect(send.disabled).toBe(true)
    await act(async () => finish(made))
    act(() => send.click())
    expect(onSend).toHaveBeenCalledWith('', [shot, made])
  })

  it('keeps a picture pasted while a HEIC photo is prepared, after it', async () => {
    let finish: (file: File | null) => void = () => undefined
    vi.mocked(readHeic).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render()
    paste([heic()])
    paste([picture('later.png')])
    expect(chips()).toEqual([])
    await act(async () => finish(jpeg('IMG_1.jpg')))
    expect(chips()).toEqual(['IMG_1.jpg', 'later.png'])
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false)
  })

  it('goes by the size of the JPEG, not of the HEIC photo', async () => {
    const large = (file: File) => Object.defineProperty(file, 'size', { value: MAX_FILE_BYTES + 1 })
    vi.mocked(readHeic).mockResolvedValueOnce(jpeg('IMG_1.jpg')).mockResolvedValueOnce(null)
    render()
    await act(async () => void paste([large(heic())]))
    expect(chips()).toEqual(['IMG_1.jpg'])
    // One that can't be read would go as it is: too large.
    await act(async () => void paste([large(heic('IMG_2.HEIC'))]))
    expect(chips()).toEqual(['IMG_1.jpg'])
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('sends a HEIC photo that can not be read as the file it is', async () => {
    vi.mocked(readHeic).mockResolvedValue(null)
    render()
    const file = heic()
    await act(async () => void paste([file]))
    act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(onSend).toHaveBeenCalledWith('', [file])
  })

  it('leaves pasted text, and files that are not pictures, to the field', () => {
    render()
    expect(paste([])).toBe(true)
    expect(paste([new File(['x'], 'notes.pdf', { type: 'application/pdf' })])).toBe(true)
    expect(chips()).toEqual([])
  })

  it('takes no picture where files can not be sent yet', () => {
    render({ noFilesReason: 'Files can be sent once they accept.' })
    expect(paste([picture()])).toBe(true)
    expect(chips()).toEqual([])
  })

  it('says so when the pictures are more than a message holds', () => {
    render()
    paste(Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => picture(`${i}.png`)))
    expect(chips()).toEqual([])
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  describe('videos', () => {
    const facts: VideoFacts = { bytes: 60_000_000, width: 1920, height: 1080, seconds: 20, fps: 30, playsEverywhere: false, encodes: true, audioBits: 0, recordedAt: null, poster: null }
    const video = (size = 60_000_000) => Object.defineProperty(new File(['x'], 'trip.mov', { type: 'video/quicktime' }), 'size', { value: size })

    async function choose(file: File) {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]')!
      // The picker opens.
      input.click = () => undefined
      act(() => host.querySelector<HTMLButtonElement>('button[aria-label^="Attach"]')!.click())
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    }
    const send = () => act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())

    it('takes one larger than a file may be, since it is made smaller as it is sent', async () => {
      vi.mocked(readVideo).mockResolvedValue(facts)
      render()
      const file = video()
      await choose(file)
      send()
      expect(onSend).toHaveBeenCalledWith('', [file])
    })

    it('refuses one too long to fit, and says why', async () => {
      vi.mocked(readVideo).mockResolvedValue({ ...facts, seconds: 7200 })
      render()
      await choose(video())
      expect(chips()).toEqual([])
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('too long')
    })

    it('holds one it can not read to the size of a file', async () => {
      vi.mocked(readVideo).mockResolvedValue(null)
      render()
      await choose(video())
      expect(chips()).toEqual([])
      await choose(video(1000))
      expect(chips()).toEqual(['trip.mov'])
    })

    it('takes a photo after a large video, too', async () => {
      vi.mocked(readVideo).mockResolvedValue(facts)
      render()
      await choose(video())
      await choose(new File(['x'], 'beach.jpg', { type: 'image/jpeg' }))
      expect(chips()).toEqual(['trip.mov', 'beach.jpg'])
    })

    it('waits with Send until a recorded one is in the draft, which a sign-out ends', async () => {
      const recorded = { ...facts, recordedAt: Date.now() }
      let second = () => {}
      // Read again as the round one it became: that takes its time.
      vi.mocked(readVideo).mockReset().mockResolvedValueOnce(recorded).mockReturnValue(new Promise((resolve) => (second = () => resolve(recorded))))
      render()
      type('Look')
      await choose(video())
      const shown = chips()
      expect(shown.length === 1 || host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
      act(() => clearSession())
      await act(async () => second())
      expect(chips()).toEqual([])
    })

    it('makes one recorded in the picker round, and leaves one from the gallery as it is', async () => {
      render()
      vi.mocked(readVideo).mockImplementation(async () => ({ ...facts, recordedAt: Date.now() }))
      await choose(video())
      vi.mocked(readVideo).mockResolvedValue({ ...facts, recordedAt: Date.now() - 3_600_000 })
      await choose(video())
      send()
      expect(onSend.mock.calls[0][1].map(({ type }) => type)).toEqual(['video/quicktime; pletyvo-round=1', 'video/quicktime'])
    })
  })
})
