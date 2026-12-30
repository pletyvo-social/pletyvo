import { keepUnsaved } from '@pletyvo/core/unsaved'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { askBeforeLeaving } from './askBeforeLeaving'

/** Whether closing or reloading the page now asks first. */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
let kept = false
const changed = keepUnsaved(() => kept, { ask: true })
const keep = (some: boolean) => {
  kept = some
  changed()
}

describe('askBeforeLeaving', () => {
  afterEach(() => vi.restoreAllMocks())

  it('asks while something would be lost, and has the page listen no longer than that', () => {
    const listens = vi.spyOn(window, 'addEventListener')
    const stop = askBeforeLeaving()
    expect(asks()).toBe(false)
    expect(listens).not.toHaveBeenCalled()
    keep(true)
    expect(asks()).toBe(true)
    const unlistens = vi.spyOn(window, 'removeEventListener')
    keep(false)
    expect(asks()).toBe(false)
    expect(unlistens).toHaveBeenCalledWith('beforeunload', listens.mock.calls[0][1])
    stop()
  })

  it('asks no more once stopped', () => {
    const stop = askBeforeLeaving()
    keep(true)
    stop()
    expect(asks()).toBe(false)
    keep(false)
  })
})
