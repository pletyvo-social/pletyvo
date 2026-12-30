import { ApiError } from '@pletyvo/api-client/api'
import { deletePost, getPost } from '@pletyvo/core/posts'
import type { Post } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { PostPage } from './PostPage'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@pletyvo/core/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/posts')>()),
  getPost: vi.fn(),
  deletePost: vi.fn(),
}))

// The comments have their own tests: here only whether the page opens them.
vi.mock('../components/Comments', async () => {
  const { createElement } = await import('react')
  return {
    Comments: ({ hidden, autoFocus }: { hidden: boolean; autoFocus: boolean }) =>
      createElement('p', null, `comments ${hidden ? 'hidden' : 'open'}${autoFocus ? ' focused' : ''}`),
  }
})

vi.mock('@pletyvo/core/myProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/myProfile')>()),
  useMyProfile: () => ({ profile: { handle: '@me@example.org' } }),
}))

const me = {
  id: 'u1',
  type: 'person' as const,
  username: 'me',
  handle: '@me@example.org',
  displayName: 'Me',
  verified: false,
  url: 'https://example.org/@me',
  avatar: null,
  persona: null,
}

const post: Post = {
  id: 'p1',
  url: 'https://example.org/posts/p1',
  author: me,
  wall: me,
  content: '<p>Hello</p>',
  visibility: 'public',
  media: [],
  createdAt: '2026-01-01T10:00:00.000Z',
  editedAt: null,
  comments: 0,
  likes: { count: 0, liked: false },
  share: null,
  writtenBy: null,
  pinned: false,
  permissions: { edit: false, delete: true, comment: true, share: true, pin: false },
}

describe('PostPage', () => {
  let host: HTMLDivElement
  let root: Root
  let at = ''

  function Where() {
    at = useLocation().pathname
    return null
  }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.mocked(getPost).mockReset()
    vi.mocked(deletePost).mockReset()
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open')
    }
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  async function render() {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/p/p1'] },
          createElement(Where),
          createElement(Link, { to: '/elsewhere' }, 'leave'),
          createElement(Link, { to: '/p/p2' }, 'another'),
          createElement(
            Routes,
            null,
            createElement(Route, { path: 'p/:id', element: createElement(PostPage) }),
            createElement(Route, { path: 'elsewhere', element: createElement('p', null, 'elsewhere') }),
            createElement(Route, { path: 'feed', element: createElement('p', null, 'the feed') }),
          ),
        ),
      )
    })
  }

  it('says so, with a way back to the feed, when the post is not there', async () => {
    vi.mocked(getPost).mockRejectedValue(new ApiError(404, 'POST_NOT_FOUND', 'No such post.'))
    await render()
    expect(host.textContent).toContain("This post doesn't exist")
    const link = host.querySelector<HTMLAnchorElement>('a[href="/feed"]')!
    expect(link.textContent).toBe('Back to the feed')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('offers a retry on other errors', async () => {
    vi.mocked(getPost).mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'Broken.'))
    vi.mocked(getPost).mockResolvedValueOnce(post)
    await render()
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Broken.')
    await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
    expect(getPost).toHaveBeenCalledTimes(2)
    expect(host.querySelector('article')).not.toBeNull()
  })

  it('shows the other post once its address opens here, whichever answers last', async () => {
    const answers: Record<string, (post: Post) => void> = {}
    vi.mocked(getPost).mockImplementation((id) => new Promise((resolve) => (answers[id] = resolve)))
    await render()
    act(() => host.querySelector<HTMLAnchorElement>('a[href="/p/p2"]')!.click())
    await act(async () => answers.p1({ ...post, content: '<p>One</p>' }))
    expect(host.querySelector('article')).toBeNull()
    await act(async () => answers.p2({ ...post, id: 'p2', content: '<p>Two</p>' }))
    expect(host.querySelector('article')!.textContent).toContain('Two')
    expect(vi.mocked(getPost).mock.calls).toEqual([['p1'], ['p2']])
  })

  it('shows the post with its comments open and without taking the focus', async () => {
    vi.mocked(getPost).mockResolvedValue(post)
    await render()
    expect(getPost).toHaveBeenCalledWith('p1')
    expect(host.querySelector('article')!.textContent).toContain('Hello')
    expect(host.textContent).toContain('comments open')
    expect(host.textContent).not.toContain('focused')
  })

  it('leaves for the feed once the post is deleted', async () => {
    vi.mocked(getPost).mockResolvedValue(post)
    vi.mocked(deletePost).mockResolvedValue()
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
    await act(async () => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button:last-of-type')!.click())
    expect(deletePost).toHaveBeenCalledWith(post)
    expect(at).toBe('/feed')
  })

  it('does not pull the person back to the feed after they left while it was deleting', async () => {
    vi.mocked(getPost).mockResolvedValue(post)
    let done: () => void = () => {}
    vi.mocked(deletePost).mockImplementation(() => new Promise<void>((resolve) => (done = resolve)))
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
    await act(async () => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button:last-of-type')!.click())
    await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/elsewhere"]')!.click())
    expect(at).toBe('/elsewhere')
    await act(async () => done())
    expect(at).toBe('/elsewhere')
  })

  it('stays when the delete fails', async () => {
    vi.mocked(getPost).mockResolvedValue(post)
    vi.mocked(deletePost).mockRejectedValue(new ApiError(500, 'INTERNAL', 'Broken.'))
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click())
    await act(async () => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
    await act(async () => host.querySelector<HTMLButtonElement>('dialog button:last-of-type')!.click())
    expect(at).toBe('/p/p1')
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Broken.')
  })
})
