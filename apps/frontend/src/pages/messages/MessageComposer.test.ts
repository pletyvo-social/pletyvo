import { MAX_ATTACHMENTS, MAX_FILE_BYTES } from '@pletyvo/e2ee'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { readHeic } from '../../lib/heic'
import { heic, jpeg } from '../../test/pictures'
import { MessageComposer } from './MessageComposer'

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

  beforeEach(() => {
    onSend = vi.fn<(text: string, files: File[]) => void>()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render(props: { noFilesReason?: string; disabledReason?: string } = {}) {
    act(() => root.render(createElement(MessageComposer, { onSend, ...props })))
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
})
