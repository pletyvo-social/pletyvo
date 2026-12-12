import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from './api'
import { setLiked } from './posts'

vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof import('./api')>()), api: vi.fn() }))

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
