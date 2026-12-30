import { ApiError, api } from '@pletyvo/api-client/api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendDraft, setLiked } from './posts'

vi.mock('@pletyvo/api-client/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@pletyvo/api-client/api')>()), api: vi.fn() }))

describe('setLiked', () => {
  afterEach(() => vi.mocked(api).mockReset())

  it('counts an unlike answered "no such post" as done, with no answer', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(404, 'POST_NOT_FOUND', 'No such post.'))
    await expect(setLiked('p1', false)).resolves.toBeUndefined()
  })

  it('still fails a like answered "no such post", and other unlike errors', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(404, 'POST_NOT_FOUND', 'No such post.'))
    await expect(setLiked('p1', true)).rejects.toBeInstanceOf(ApiError)
    vi.mocked(api).mockRejectedValue(new ApiError(500, 'INTERNAL', 'Broken.'))
    await expect(setLiked('p1', false)).rejects.toBeInstanceOf(ApiError)
  })
})

describe('sendDraft', () => {
  afterEach(() => vi.mocked(api).mockReset())
  const ids = () => vi.mocked(api).mock.calls.map(([, init]) => (init!.body as { draftId: string }).draftId)

  it('sends a failed draft again under its id, and any other under a new one', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('lost')).mockResolvedValue({})
    await expect(sendDraft('/a', { content: 'x' })).rejects.toThrow('lost')
    await sendDraft('/a', { content: 'x' })
    await sendDraft('/a', { content: 'x' })
    const [first, again, next] = ids()
    expect(again).toBe(first)
    expect(next).not.toBe(first)
  })

  it('takes a draft changed since for another one', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('lost')).mockResolvedValue({})
    await expect(sendDraft('/a', { content: 'x' })).rejects.toThrow('lost')
    await sendDraft('/a', { content: 'y' })
    const [first, changed] = ids()
    expect(changed).not.toBe(first)
  })
})
