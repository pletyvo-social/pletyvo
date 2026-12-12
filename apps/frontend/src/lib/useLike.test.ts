import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLiked, type Likes } from './posts'
import { useLike } from './useLike'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./posts', () => ({ setLiked: vi.fn() }))

type Shown = ReturnType<typeof useLike>

describe('useLike', () => {
  let host: HTMLDivElement
  let root: Root
  let shown: Shown

  function Probe({ id, initial }: { id: string; initial: Likes }) {
    shown = useLike(id, initial)
    return null
  }
  const render = (id: string, initial: Likes) => act(() => root.render(createElement(Probe, { id, initial })))

  beforeEach(() => {
    host = document.createElement('div')
    root = createRoot(host)
    vi.mocked(setLiked).mockReset()
  })
  afterEach(() => act(() => root.unmount()))

  it('starts over for another id, ignoring what the old one still reports', async () => {
    let fail: () => void = () => {}
    vi.mocked(setLiked).mockImplementation(() => new Promise((_, reject) => (fail = () => reject(new Error('no')))))
    render('a', { count: 1, liked: false })
    act(() => shown.toggle())
    expect(shown).toMatchObject({ count: 2, liked: true })

    render('b', { count: 9, liked: true })
    expect(shown).toMatchObject({ count: 9, liked: true, failed: false })

    await act(async () => fail())
    expect(shown).toMatchObject({ count: 9, liked: true, failed: false })
  })
})
