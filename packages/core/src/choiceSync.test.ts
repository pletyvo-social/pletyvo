import type { Likes } from '@pletyvo/types'
import { describe, expect, it, vi } from 'vitest'
import { createChoiceSync } from './choiceSync'
import { likeRules } from './useLike'

/** A send whose answers the test hands out one by one. */
function manualSend() {
  const pending: { liked: boolean; settle: (answer: Likes | void) => void; fail: () => void }[] = []
  const send = vi.fn(
    (liked: boolean) =>
      new Promise<Likes | void>((resolve, reject) => {
        pending.push({ liked, settle: resolve, fail: () => reject(new Error('no')) })
      }),
  )
  return { send, pending }
}

const tick = () => new Promise((resolve) => setTimeout(resolve))

function setup(initial: Likes) {
  const { send, pending } = manualSend()
  const onChange = vi.fn()
  const onError = vi.fn()
  const sync = createChoiceSync({ ...likeRules, initial, send, onChange, onError })
  return { sync, send, pending, onChange, onError }
}

describe('createChoiceSync', () => {
  it('shows the wish at once and sends it', () => {
    const { sync, send, onChange } = setup({ count: 2, liked: false })
    sync.want(true)
    expect(onChange).toHaveBeenLastCalledWith({ count: 3, liked: true })
    expect(send).toHaveBeenCalledWith(true)
  })

  it('takes the counts the server answers with', async () => {
    const { sync, pending, onChange } = setup({ count: 2, liked: false })
    sync.want(true)
    pending[0].settle({ count: 7, liked: true })
    await tick()
    expect(onChange).toHaveBeenLastCalledWith({ count: 7, liked: true })
    expect(sync.view).toEqual({ count: 7, liked: true })
  })

  it('keeps its own count when the answer has none', async () => {
    const { sync, pending } = setup({ count: 2, liked: false })
    sync.want(true)
    pending[0].settle()
    await tick()
    expect(sync.view).toEqual({ count: 3, liked: true })
  })

  it('sends one request at a time and only the last wish after it', async () => {
    const { sync, send, pending } = setup({ count: 0, liked: false })
    sync.want(true)
    sync.want(false)
    sync.want(true)
    sync.want(false)
    expect(send).toHaveBeenCalledTimes(1)
    pending[0].settle({ count: 1, liked: true })
    await tick()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith(false)
    pending[1].settle({ count: 0, liked: false })
    await tick()
    expect(send).toHaveBeenCalledTimes(2)
    expect(sync.view).toEqual({ count: 0, liked: false })
  })

  it('sends nothing more when the wish is back to what the server has', async () => {
    const { sync, send, pending } = setup({ count: 0, liked: false })
    sync.want(true)
    sync.want(false)
    sync.want(true)
    pending[0].settle({ count: 1, liked: true })
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when the wish is what the server already has', () => {
    const { sync, send } = setup({ count: 1, liked: true })
    sync.want(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('goes back to the server state when a request fails', async () => {
    const { sync, pending, onChange, onError } = setup({ count: 4, liked: false })
    sync.want(true)
    pending[0].fail()
    await tick()
    expect(onChange).toHaveBeenLastCalledWith({ count: 4, liked: false })
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('goes back to the last answered state when a later request fails', async () => {
    const { sync, pending, onChange } = setup({ count: 0, liked: false })
    sync.want(true)
    sync.want(false)
    pending[0].settle({ count: 1, liked: true })
    await tick()
    pending[1].fail()
    await tick()
    expect(onChange).toHaveBeenLastCalledWith({ count: 1, liked: true })
  })

  it('can send again after a failure', async () => {
    const { sync, send, pending } = setup({ count: 0, liked: false })
    sync.want(true)
    pending[0].fail()
    await tick()
    sync.want(true)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('is busy until its requests are done, then says it settled', async () => {
    const { send, pending } = manualSend()
    const onSettled = vi.fn()
    const sync = createChoiceSync({ ...likeRules, initial: { count: 0, liked: false }, send, onChange: vi.fn(), onError: vi.fn(), onSettled })
    expect(sync.busy).toBe(false)
    sync.want(true)
    expect(sync.busy).toBe(true)
    pending[0].settle()
    await tick()
    expect(sync.busy).toBe(false)
    expect(onSettled).toHaveBeenCalledTimes(1)
  })
})
