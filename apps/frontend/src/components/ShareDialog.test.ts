import { ApiError } from '@pletyvo/api-client/api'
import { sharePost } from '@pletyvo/core/posts'
import type { Post } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { ShareDialog } from './ShareDialog'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@pletyvo/core/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/posts')>()),
  sharePost: vi.fn(),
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
  persona: null,
}

const post: Post = {
  id: 'p1',
  url: 'https://example.org/posts/p1',
  author: olena,
  wall: olena,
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
  permissions: { edit: false, delete: false, comment: true, share: true, pin: false },
}

const share: Post = { ...post, id: 's1', content: '<p>Look</p>', share: { post } }

/** Types into a field the way the browser does, so React sees the change. */
function type(field: HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('ShareDialog', () => {
  let host: HTMLDivElement
  let root: Root
  let onClose: () => void
  let onShared: (share: Post) => void
  /** Answers the share being sent. */
  let answer: { resolve: (post: Post) => void; reject: (error: unknown) => void }

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.mocked(sharePost).mockImplementation(() => new Promise((resolve, reject) => (answer = { resolve, reject })))
    onClose = vi.fn<() => void>()
    onShared = vi.fn<(share: Post) => void>()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root.render(
        createElement(ShareDialog, {
          open: true,
          post,
          preview: createElement('p', null, 'The post shared'),
          onClose,
          onShared,
        }),
      ),
    )
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.resetAllMocks()
  })

  const words = () => host.querySelector('textarea')!
  const audience = () => host.querySelector('select')!
  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('button')]
  const submit = () => act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())

  it('shows the post being shared and starts in the words', () => {
    expect(host.querySelector('h2')!.textContent).toBe('Share on your wall')
    expect(host.textContent).toContain('The post shared')
    expect(document.activeElement).toBe(words())
    expect(audience().value).toBe('public')
  })

  it('sends the words and the audience, holds everything still meanwhile, then hands over the share', async () => {
    type(words(), '  Look at this  ')
    choose(audience(), 'followers')
    expect(host.textContent).toContain('Only your friends will see it.')
    submit()
    expect(sharePost).toHaveBeenCalledWith('p1', { content: 'Look at this', visibility: 'followers' })

    expect(buttons().every((button) => button.disabled)).toBe(true)
    expect(audience().disabled).toBe(true)
    expect(words().readOnly).toBe(true)
    // Escape and the backdrop don't close it while the share is on its way.
    act(() => {
      host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => answer.resolve(share))
    expect(onShared).toHaveBeenCalledWith(share)
    expect(words().value).toBe('')
    expect(audience().value).toBe('public')
  })

  it('stays open when Escape closes a dialog inside the preview', () => {
    act(() =>
      root.render(
        createElement(ShareDialog, {
          open: true,
          post,
          preview: createElement('dialog', { 'data-viewer': '' }, 'Photo'),
          onClose,
          onShared,
        }),
      ),
    )
    act(() => {
      host.querySelector('[data-viewer]')!.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()
    act(() => {
      host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('sends no words when none were written', () => {
    submit()
    expect(sharePost).toHaveBeenCalledWith('p1', { content: null, visibility: 'public' })
  })

  it('says why it failed and lets the user try again', async () => {
    type(words(), 'Look')
    submit()
    await act(async () => answer.reject(new ApiError(403, 'WALL_CLOSED', 'You can’t post on this wall.')))
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('You can’t post on this wall.')
    expect(onShared).not.toHaveBeenCalled()
    expect(buttons().some((button) => button.disabled)).toBe(false)
    expect(words().readOnly).toBe(false)
    expect(words().value).toBe('Look')
  })

  it('words a post that can’t be shared for every reason the server has', async () => {
    submit()
    await act(async () =>
      answer.reject(new ApiError(403, 'NOT_SHAREABLE', 'This post can’t be shared: only public posts can.')),
    )
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(
      "This post can't be shared: it isn't public, or it's no longer available.",
    )
  })

  it('closes on Cancel and forgets the draft', () => {
    type(words(), 'Look')
    act(() => buttons().find((button) => button.textContent === 'Cancel')!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(words().value).toBe('')
  })
})
