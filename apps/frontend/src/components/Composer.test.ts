import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { jpeg, pick, stubPictures } from '../test/pictures'
import { Composer } from './Composer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Composer', () => {
  let host: HTMLDivElement
  let root: Root
  const onSubmit = vi.fn()

  beforeEach(() => {
    stubPictures()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    onSubmit.mockReset().mockResolvedValue(undefined)
    act(() =>
      root.render(createElement(Composer, { label: 'New post', placeholder: '', onSubmit, place: 'ownWall' })),
    )
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!

  it('publishes photos without words', async () => {
    expect(submit().disabled).toBe(true)
    await pick(host, [jpeg()])
    expect(host.querySelectorAll('img')).toHaveLength(1)
    expect(submit().disabled).toBe(false)
    await act(async () => submit().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: '', images: [expect.objectContaining({ width: 800, height: 600 })] }),
    )
  })
})
