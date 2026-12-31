import { setLiked, setPinned, sharePost } from '@pletyvo/core/posts'
import type { Post } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { PostCard } from './PostCard'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@pletyvo/core/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/posts')>()),
  setLiked: vi.fn(),
  setPinned: vi.fn(),
  sharePost: vi.fn(),
}))

// Only the handle is read, to word the delete dialog.
vi.mock('@pletyvo/core/myProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/myProfile')>()),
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
  persona: null,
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
  writtenBy: null,
  pinned: false,
  permissions: { edit: false, delete: false, comment: true, share: true, pin: false },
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

  // A post of its own each time: what became of its likes is remembered with it.
  function render() {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post: { ...post, likes: { ...post.likes } } }))))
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

describe('PostCard sharing', () => {
  let host: HTMLDivElement
  let root: Root
  const writeText = vi.fn()

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    // jsdom has no modal dialogs and no clipboard.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    writeText.mockReset()
    vi.mocked(sharePost).mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function render(shown: Post) {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post: shown }))))
  }

  const shareButton = () => host.querySelector<HTMLButtonElement>('footer [aria-haspopup="menu"]')!
  const items = () => [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  const embed = () => host.querySelector('[role="group"]')

  it('offers only the link for a post that may not be shared, and says it was copied', async () => {
    writeText.mockResolvedValue(undefined)
    render({ ...post, permissions: { ...post.permissions, share: false } })
    act(() => shareButton().click())
    expect(items().map((item) => item.textContent)).toEqual(['Copy link'])
    await act(async () => items()[0].click())
    expect(writeText).toHaveBeenCalledWith('https://example.org/p/p1')
    expect(host.textContent).toContain('Link copied.')
    expect(document.activeElement).toBe(shareButton())
  })

  it('says so when the link could not be copied', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(post)
    act(() => shareButton().click())
    await act(async () => items()[1].click())
    expect(host.textContent).toContain("Couldn't copy the link.")
  })

  it('shares on the wall from the menu, then says so with a way to the share', async () => {
    vi.mocked(sharePost).mockResolvedValue({ ...post, id: 's1', share: { post } })
    render(post)
    act(() => shareButton().click())
    expect(items().map((item) => item.textContent)).toEqual(['Share on my wall', 'Copy link'])
    act(() => items()[0].click())
    const dialog = host.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    // The preview is the post itself, opening nothing from inside the dialog.
    expect(dialog.querySelector('[role="group"]')!.textContent).toContain('Hello')
    expect(dialog.querySelector('[role="group"] a')).toBeNull()

    await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(sharePost).toHaveBeenCalledWith('p1', { content: null, visibility: 'public' })
    expect(dialog.open).toBe(false)
    expect(host.textContent).toContain('Shared on your wall.')
    expect(host.querySelector('a[href="/p/s1"]')!.textContent).toBe('View')
  })

  it('shows the shared post under the words, opening its page', () => {
    render({ ...post, id: 's1', content: '<p>Look</p>', share: { post } })
    expect(host.querySelector('header')!.textContent).toContain('shared a post')
    expect(embed()!.textContent).toContain('Hello')
    expect(embed()!.querySelector('a')!.getAttribute('href')).toBe('/p/p1')
  })

  it('names the shared post by its time in words, never as an object', () => {
    render({ ...post, id: 's1', content: '<p>Look</p>', share: { post } })
    const label = embed()!.querySelector('a')!.getAttribute('aria-label')!
    expect(label).toBe(`Open the shared post, ${embed()!.querySelector('time')!.textContent}`)
    expect(label).not.toContain('[object')
  })

  it('opens a shared post from another server there', () => {
    const remote = { ...olena, handle: '@ivan@far.example', url: 'https://far.example/@ivan' }
    const original = { ...post, author: remote, wall: remote, url: 'https://far.example/notes/1' }
    render({ ...post, id: 's1', share: { post: original } })
    const link = embed()!.querySelector('a')!
    expect(link.getAttribute('href')).toBe('https://far.example/notes/1')
    expect(link.getAttribute('target')).toBe('_blank')
  })

  /** A persona in the oak accent: its avatar is drawn in `header-control`, with a dashed ring. */
  const torvald = {
    ...olena,
    id: 'p9',
    type: 'persona' as const,
    username: 'p_abc123def456',
    handle: '@p_abc123def456@example.org',
    displayName: 'Torvald',
    persona: { accent: 'oak' as const, deleted: false },
  }
  const personaAvatarIn = (scope: Element) =>
    scope.querySelector<HTMLElement>('[data-persona]')?.style.getPropertyValue('--avatar-bg')

  it("draws a shared persona post's author as everywhere: in its accent, with the dashed ring", () => {
    render({ ...post, id: 's1', share: { post: { ...post, author: torvald } } })
    expect(personaAvatarIn(embed()!)).toBe('var(--color-header-control)')
  })

  it("draws a persona as everywhere over the photos of its post, and of a post it shared", async () => {
    const photo = { id: 'm1', url: 'https://example.org/m1.webp', smallUrl: 'https://example.org/m1-s.webp', width: 800, height: 600, blurhash: null, altText: null }
    const open = async () => act(async () => host.querySelector<HTMLAnchorElement>('a[aria-haspopup="dialog"]')!.click())

    render({ ...post, author: torvald, media: [photo] })
    await open()
    expect(personaAvatarIn(host.querySelector('dialog')!)).toBe('var(--color-header-control)')

    act(() => root.unmount())
    root = createRoot(host)
    render({ ...post, id: 's1', share: { post: { ...post, author: torvald, media: [photo] } } })
    await open()
    expect(personaAvatarIn(host.querySelector('dialog')!)).toBe('var(--color-header-control)')
  })

  it('says the shared post is gone, without words of its own', () => {
    render({ ...post, id: 's1', content: '', share: { post: null }, permissions: { ...post.permissions, share: false } })
    const gone = [...host.querySelector('article')!.children].find(
      (child) => child.textContent === 'This post is no longer available.',
    )!
    expect(embed()).toBeNull()
    // No empty box for the words: the note sits right under the header.
    expect(gone.previousElementSibling!.tagName).toBe('HEADER')
  })
})

describe('PostCard deletion', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const me = { ...olena, handle: '@me@example.org' }
  const mine: Post = { ...post, author: me, wall: me, permissions: { ...post.permissions, delete: true } }

  /** What the dialog asking to delete it says. */
  function asked(shown: Post) {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post: shown, onDelete: vi.fn() }))))
    act(() => host.querySelector<HTMLButtonElement>('header [aria-haspopup="menu"]')!.click())
    act(() => host.querySelector<HTMLElement>('[role="menuitem"]')!.click())
    const dialog = host.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    return dialog.textContent
  }

  const federated = 'Servers that already got the post will be asked to delete it.'

  it('says other servers are asked too, of what was sent to them: public posts and those for friends on her wall', () => {
    expect(asked(mine)).toContain(federated)
    expect(asked({ ...mine, visibility: 'followers' })).toContain(federated)
  })

  it('says nothing of other servers for what stays here', () => {
    expect(asked({ ...mine, visibility: 'wall_only' })).not.toContain(federated)
    const wall = { ...olena, id: 'u2', handle: '@ivan@example.org' }
    expect(asked({ ...mine, wall, visibility: 'followers' })).not.toContain(federated)
  })
})

describe('PostCard authors', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const group = {
    ...olena,
    id: 'g1',
    type: 'group' as const,
    username: 'dungeons',
    handle: '@dungeons@example.org',
    displayName: 'Saturday Dungeons',
  }
  const torvald = {
    ...olena,
    id: 'p1',
    type: 'persona' as const,
    username: 'p_abc123def456',
    handle: '@p_abc123def456@example.org',
    displayName: 'Torvald',
    persona: { accent: 'oak' as const, deleted: false },
  }
  const sergii = { ...olena, id: 'u2', username: 'sergii', handle: '@sergii@example.org', displayName: 'Serhii' }

  function render(shown: Post) {
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post: shown, wallHandle: group.handle }))))
    return host
  }
  const text = () => host.textContent ?? ''

  it('marks a persona’s post, and names nobody behind it when the viewer may not know', () => {
    render({ ...post, author: torvald, wall: group, writtenBy: null })
    expect(text()).toContain('Torvald')
    expect(text()).toContain('group profile')
    expect(text()).not.toContain('Serhii')
    expect(host.querySelector('[data-persona]')).not.toBeNull()
  })

  it('says who plays a persona when its members may know', () => {
    render({ ...post, author: torvald, wall: group, writtenBy: { actor: sergii, visibleTo: 'members' } })
    expect(text()).toContain('written by')
    expect(text()).toContain('Serhii')
    expect(text()).not.toContain('only moderators see this')
  })

  it('shows a moderator who wrote what the group wrote, as theirs alone to see', () => {
    render({ ...post, author: group, wall: group, writtenBy: { actor: sergii, visibleTo: 'moderators' } })
    expect(text()).toContain('posted as the group')
    expect(text()).toContain('Author:')
    expect(text()).toContain('Serhii')
    expect(text()).toContain('only moderators see this')
  })

  it('says a pinned post is pinned', () => {
    render({ ...post, author: group, wall: group, pinned: true })
    expect(text()).toContain('Pinned')
  })

  it('keeps the name of a persona deleted without what it wrote', () => {
    render({
      ...post,
      author: { ...torvald, persona: { accent: 'oak', deleted: true } },
      wall: group,
      writtenBy: null,
    })
    expect(text()).toContain('Torvald')
    expect(text()).not.toContain('Deleted profile')
  })

  it('signs a deleted persona’s post as a deleted profile', () => {
    render({
      ...post,
      author: { ...torvald, displayName: null, persona: { accent: 'sand', deleted: true } },
      wall: group,
      writtenBy: null,
    })
    expect(text()).toContain('Deleted profile')
    expect(text()).not.toContain('p_abc123def456')
  })
})

describe('PostCard pinning', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('shows the pin at once where no list reloads, as in the feed', async () => {
    const group = { ...olena, id: 'g1', type: 'group' as const, username: 'dungeons', handle: '@dungeons@example.org' }
    const shown: Post = { ...post, author: group, wall: group, permissions: { ...post.permissions, pin: true } }
    vi.mocked(setPinned).mockResolvedValue({ ...shown, pinned: true })
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post: shown }))))
    expect(host.textContent).not.toContain('Pinned')
    act(() => host.querySelector<HTMLButtonElement>('header button[aria-haspopup]')!.click())
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Pin to the top'))!
    await act(async () => item.click())
    expect(setPinned).toHaveBeenCalledWith('p1', true)
    expect(host.textContent).toContain('Pinned')
    // The list's newer word wins: another post of the group was pinned since.
    act(() => root.render(createElement(MemoryRouter, null, createElement(PostCard, { post: { ...shown, pinned: false } }))))
    expect(host.textContent).not.toContain('Pinned')
  })
})
