import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { fetchComments, postComment } from '../lib/comments'
import { MyProfileContext, type MyProfileStore } from '../lib/myProfile'
import type { Identity } from '../lib/personas'
import type { Post } from '../lib/posts'
import { Comments } from './Comments'
import { IdentityProvider } from './IdentityProvider'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/comments', async (original) => ({
  ...(await original<typeof import('../lib/comments')>()),
  fetchComments: vi.fn(),
  postComment: vi.fn(),
}))

const store = { profile: { username: 'olena', handle: '@olena@example.org', displayName: 'Olena' } } as unknown as MyProfileStore
const actor = (id: string, type: 'person' | 'group' | 'persona', displayName: string) => ({
  id,
  type,
  username: id,
  handle: `@${id}@example.org`,
  displayName,
  verified: false,
  url: `https://example.org/${id}`,
  avatar: null,
  persona: type === 'persona' ? { accent: 'oak' as const, deleted: false } : null,
})
const group = actor('g1', 'group', 'Saturday Dungeons')
const post = {
  id: 'post-1',
  url: 'https://example.org/posts/post-1',
  author: group,
  writtenBy: null,
  wall: group,
  content: '<p>Hi</p>',
  visibility: 'public',
  media: [],
  createdAt: '2026-12-15T10:00:00.000Z',
  editedAt: null,
  pinned: false,
  comments: 0,
  likes: { count: 0, liked: false },
  share: null,
  permissions: { edit: false, delete: false, comment: true, share: true, pin: false },
} as Post
const identities: Identity[] = [
  { kind: 'me', key: 'me', actor: actor('me', 'person', 'Olena') },
  { kind: 'persona', key: 'persona-1', actor: actor('persona-1', 'persona', 'Torvald') },
]

describe('Comments: whom to comment as', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.mocked(fetchComments).mockResolvedValue({ items: [], nextCursor: null })
    vi.mocked(postComment).mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const choose = vi.fn()

  async function render(wallId: string, chosen: Identity = identities[0], waiting = false) {
    await act(async () =>
      root.render(
        createElement(
          MyProfileContext,
          { value: store },
          createElement(
            MemoryRouter,
            null,
            createElement(
              IdentityProvider,
              { wallId, identities, chosen, choose, waiting },
              createElement(Comments, { post, id: 'c', count: 0, onCountChange: () => {} }),
            ),
          ),
        ),
      ),
    )
  }
  const switcher = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Comment as"]')

  it('switches whom the comment goes out as, and sends it so', async () => {
    await render('g1')
    expect(switcher()!.getAttribute('aria-label')).toBe('Comment as: Olena')
    // The group page passes the new choice back down.
    choose.mockImplementation((key: string) => void render('g1', identities.find((i) => i.key === key)))
    await act(async () => switcher()!.click())
    expect(switcher()!.getAttribute('aria-label')).toBe('Comment as: Torvald')

    vi.mocked(postComment).mockResolvedValue({
      id: 'c1',
      postId: 'post-1',
      author: identities[1].actor as never,
      writtenBy: null,
      content: '<p>Скриня</p>',
      createdAt: '2026-12-15T10:00:00.000Z',
      editedAt: null,
      likes: { count: 0, liked: false },
      permissions: { edit: true, delete: true },
    })
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Скриня')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(postComment).toHaveBeenCalledWith('post-1', 'Скриня', 'persona-1')
  })

  it('starts at the choice the group remembers, and remembers a new one', async () => {
    choose.mockReset()
    await render('g1', identities[1])
    expect(switcher()!.getAttribute('aria-label')).toBe('Comment as: Torvald')
    act(() => switcher()!.click())
    expect(choose).toHaveBeenCalledWith('me')
  })

  it('takes no comment while whom to comment as isn’t known', async () => {
    await render('g1', identities[0], true)
    expect(host.querySelector('textarea')).toBeNull()
  })

  it('offers no switch under another wall’s posts', async () => {
    await render('elsewhere')
    expect(switcher()).toBeNull()
  })
})
