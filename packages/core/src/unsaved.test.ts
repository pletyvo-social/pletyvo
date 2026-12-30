import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The module as at the start of the app: nothing is kept yet. */
let unsaved: typeof import('./unsaved')
beforeEach(async () => {
  vi.resetModules()
  unsaved = await import('./unsaved')
})

describe('unsaved work', () => {
  it('is there while any of those that keep some has some', () => {
    const [draft, message] = [vi.fn(() => false), vi.fn(() => false)]
    expect(unsaved.somethingUnsaved()).toBe(false)
    unsaved.keepUnsaved(draft)
    unsaved.keepUnsaved(message, { ask: true })
    expect(unsaved.somethingUnsaved()).toBe(false)
    draft.mockReturnValue(true)
    expect(unsaved.somethingUnsaved()).toBe(true)
    draft.mockReturnValue(false)
    message.mockReturnValue(true)
    expect(unsaved.somethingUnsaved()).toBe(true)
  })

  it('says when closing the app should ask first, and only for what is worth a question', () => {
    let [draft, message, rules] = [false, false, false]
    const draftChanged = unsaved.keepUnsaved(() => draft)
    const messageChanged = unsaved.keepUnsaved(() => message, { ask: true })
    const asks = vi.fn()
    const stop = unsaved.watchLeaving(asks)
    // Also of what starts to be kept later.
    const rulesChanged = unsaved.keepUnsaved(() => rules, { ask: true })
    expect(asks.mock.calls).toEqual([[false]])

    draft = true
    draftChanged()
    expect(asks).toHaveBeenCalledOnce()

    message = true
    messageChanged()
    messageChanged()
    rules = true
    rulesChanged()
    expect(asks.mock.calls).toEqual([[false], [true]])

    message = false
    messageChanged()
    expect(asks).toHaveBeenCalledTimes(2)
    rules = false
    rulesChanged()
    expect(asks.mock.calls).toEqual([[false], [true], [false]])

    stop()
    message = true
    messageChanged()
    expect(asks).toHaveBeenCalledTimes(3)
  })
})
