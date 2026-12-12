import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { setLiked, type Post } from '../lib/posts'
import { PostCard } from './PostCard'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/posts')>()),
  setLiked: vi.fn(),
}))

// Only the handle is read, to word the delete dialog.
vi.mock('../lib/myProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/myProfile')>()),
  useMyProfile: () => ({ profile: { handle: '@me@example.org' } }),
}))

const olena = {
  id: 'u1',
  type: 'person' as const,
  username: 'olena',
  handle: '@olena@example.org',
  displayName: 'Olena',
  verified: false,
  url: 'https://example.org/@olena',
  avatar: null,
}

const post: Post = {
  id: 'p1',
  url: 'https://example.org/p/p1',
  author: olena,
  wall: olena,
  content: '<p>Hello</p>',
  visibility: 'public',
  media: [],
  createdAt: '2026-01-01T10:00:00.000Z',
  editedAt: null,
  comments: 0,
  likes: { count: 2, liked: false },
  share: null,
  permissions: { edit: false, delete: false, comment: true, share: true },
}

describe('PostCard like', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.mocked(setLiked).mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render() {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post }))))
    return host.querySelector<HTMLButtonElement>('button[aria-pressed]')!
  }

  it('shows the like at once and keeps the server count', async () => {
    vi.mocked(setLiked).mockResolvedValue({ count: 5, liked: true })
    const button = render()
    expect(button.textContent).toBe('2')
    await act(async () => button.click())
    expect(setLiked).toHaveBeenCalledWith('p1', true)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.textContent).toBe('5')
  })

  it('goes back and says so when the like fails', async () => {
    vi.mocked(setLiked).mockRejectedValue(new Error('no'))
    const button = render()
    await act(async () => button.click())
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.textContent).toBe('2')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })
})
