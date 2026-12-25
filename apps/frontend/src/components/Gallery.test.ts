import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import type { Image } from '../lib/views'
import { Gallery } from './Gallery'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./VideoPlayer', () => ({
  default: ({ media }: { media: Image }) => createElement('video', { src: media.video!.url }),
}))

const image = (id: string, over: Partial<Image> = {}): Image => ({
  id,
  url: `/${id}.webp`,
  smallUrl: `/${id}-small.webp`,
  width: 320,
  height: 240,
  blurhash: null,
  altText: null,
  ...over,
})

describe('Gallery', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('shows a video as its poster until it is played, apart from the photos', async () => {
    const media = [image('photo'), image('clip', { video: { url: '/clip.mp4', duration: 67, size: 1 } })]
    await act(async () => root.render(createElement(Gallery, { media, about: () => ({ name: '', avatar: { initial: '', color: 'sand' } }) as never })))
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelectorAll('a')).toHaveLength(1)
    const play = host.querySelector('button')!
    expect(play.textContent).toContain('1:07')
    await act(async () => play.click())
    expect(host.querySelector('video')!.getAttribute('src')).toBe('/clip.mp4')
  })
})
