import { deleteComment, fetchComments, postComment } from '@pletyvo/core/comments'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import type { Identity } from '@pletyvo/core/personas'
import { editWords } from '@pletyvo/core/posts'
import { fetchReactors, setReaction } from '@pletyvo/core/reactions'
import type { Comment, Post } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { jpeg, pick, stubPictures } from '../test/pictures'
import { Comments } from './Comments'
import { IdentityProvider } from './IdentityProvider'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@pletyvo/core/posts', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/posts')>()),
  editWords: vi.fn(),
}))

vi.mock('@pletyvo/core/comments', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/comments')>()),
  fetchComments: vi.fn(),
  postComment: vi.fn(),
  deleteComment: vi.fn(),
}))
vi.mock('@pletyvo/core/reactions', async (original) => ({
  ...(await original<typeof import('@pletyvo/core/reactions')>()),
  setReaction: vi.fn(),
  fetchReactors: vi.fn(),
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
      media: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      editedAt: null,
      likes: { count: 0, liked: false },
      reactions: { items: [] },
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
    expect(postComment).toHaveBeenCalledWith('post-1', { text: 'Скриня', images: [] }, 'persona-1')
  })

  it('answers a comment, and leads to the one an answer is to', async () => {
    const said = (id: string, extra: object) => ({
      id,
      postId: 'post-1',
      author: actor('taras', 'person', 'Taras'),
      writtenBy: null,
      content: '<p>Hi</p>',
      media: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      editedAt: null,
      likes: { count: 0, liked: false },
      reactions: { items: [] },
      permissions: { edit: false, delete: false },
      ...extra,
    })
    vi.mocked(fetchComments).mockResolvedValue({ items: [said('c1', {})], nextCursor: null })
    await render('g1')
    const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)
    await act(async () => button('Reply')!.click())
    expect(host.textContent).toContain('Replying to Taras')
    expect(document.activeElement).toBe(host.querySelector('textarea'))
    await act(async () => button('Cancel')!.click())
    expect(host.textContent).not.toContain('Replying to')

    await act(async () => button('Reply')!.click())
    vi.mocked(postComment).mockResolvedValue(said('c2', { replyTo: { id: 'c1', author: actor('taras', 'person', 'Taras') } }))
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Yes')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(vi.mocked(postComment).mock.lastCall?.[1]).toEqual({ text: 'Yes', images: [], replyTo: 'c1' })
    expect(host.textContent).not.toContain('Replying to')

    Element.prototype.scrollIntoView = vi.fn()
    await act(async () => button('to Taras')!.click())
    expect(document.activeElement?.id).toBe('comment-c1')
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

describe('Comments: photos', () => {
  let host: HTMLDivElement
  let root: Root
  const author = actor('lesia', 'person', 'Lesia')
  const photo = {
    id: 'm1',
    url: 'https://example.org/media/m1.webp',
    smallUrl: 'https://example.org/media/m1-small.webp',
    width: 800,
    height: 600,
    blurhash: null,
    altText: 'A cat on a fence',
  }
  const comment = (content: string, media = [photo]) => ({
    id: `c-${content}`,
    postId: 'post-1',
    author,
    writtenBy: null,
    content,
    media,
    createdAt: '2026-12-15T10:00:00.000Z',
    editedAt: null,
    likes: { count: 0, liked: false },
    reactions: { items: [] },
    permissions: { edit: false, delete: false },
  })

  beforeEach(() => {
    stubPictures()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.mocked(fetchComments).mockResolvedValue({ items: [], nextCursor: null })
    vi.mocked(postComment).mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function render() {
    await act(async () =>
      root.render(
        createElement(
          MyProfileContext,
          { value: store },
          createElement(
            MemoryRouter,
            null,
            createElement(Comments, { post: { ...post, wall: author, author }, id: 'c', count: 0, onCountChange: () => {} }),
          ),
        ),
      ),
    )
  }

  it('sends a comment of a photo alone', async () => {
    vi.mocked(postComment).mockResolvedValue(comment(''))
    await render()
    await pick(host, [jpeg()])
    const form = host.querySelector('form')!
    expect(form.querySelectorAll('li img')).toHaveLength(1)
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(postComment).toHaveBeenCalledWith(
      'post-1',
      { text: '', images: [expect.objectContaining({ width: 800, height: 600, altText: '' })] },
      undefined,
    )
    // Sent: the form is empty again, and the comment shows its photo.
    expect(form.querySelectorAll('li img')).toHaveLength(0)
    expect(host.querySelector<HTMLImageElement>(`img[src="${photo.smallUrl}"]`)?.alt).toBe('A cat on a fence')
  })

  it('says in a status line, there before, which picture it refused', async () => {
    await render()
    const status = () => host.querySelector('form [role="status"]')
    // Present and empty first, so a screen reader announces what comes.
    expect(status()?.textContent).toBe('')
    await pick(host, [new File(['x'], 'notes.txt', { type: 'text/plain' })])
    expect(status()?.textContent).toContain('notes.txt')
  })

  it('speaks of the comment, not a post, about its photos', async () => {
    await render()
    await pick(host, Array.from({ length: 11 }, (_, n) => jpeg(`p${n}.jpg`)))
    expect(host.querySelector('form ul')?.getAttribute('aria-label')).toBe('10 photos for the comment')
    expect(host.querySelector('form [role="status"]')?.textContent).toBe('A comment can have at most 10 photos.')
  })

  const typeInto = (value: string) => {
    const field = host.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const submit = () =>
    act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  const previews = () => host.querySelectorAll('form li img')

  it('waits for pictures still being read before sending', async () => {
    const pictures = stubPictures({ held: true })
    vi.mocked(postComment).mockResolvedValue(comment('<p>Hi</p>'))
    await render()
    typeInto('Hi')
    await pick(host, [jpeg()])
    await submit()
    expect(postComment).not.toHaveBeenCalled()
    await pictures.load()
    await submit()
    expect(postComment).toHaveBeenCalledWith(
      'post-1',
      { text: 'Hi', images: [expect.objectContaining({ width: 800 })] },
      undefined,
    )
  })

  it('keeps the photos as they are while the comment is sent', async () => {
    let finish: (value: ReturnType<typeof comment>) => void = () => {}
    vi.mocked(postComment).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await render()
    await pick(host, [jpeg()])
    await submit()
    for (const button of host.querySelectorAll<HTMLButtonElement>('form li button')) {
      expect(button.disabled).toBe(true)
    }
    await pick(host, [jpeg('late.jpg')])
    expect(previews()).toHaveLength(1)
    await act(async () => finish(comment('')))
    expect(previews()).toHaveLength(0)
  })

  it('keeps to ten photos when more are picked before the first are read', async () => {
    const pictures = stubPictures({ held: true })
    await render()
    await pick(host, Array.from({ length: 6 }, (_, n) => jpeg(`a${n}.jpg`)))
    await pick(host, Array.from({ length: 6 }, (_, n) => jpeg(`b${n}.jpg`)))
    await pictures.load()
    expect(previews()).toHaveLength(10)
    expect(host.querySelector('form [role="status"]')?.textContent).toBe('A comment can have at most 10 photos.')
  })

  it('sends no sticker while a photo is still being read', async () => {
    const pictures = stubPictures({ held: true })
    await render()
    const stickers = () => host.querySelector<HTMLButtonElement>(`form button[aria-label="${i18n.t('picker.title')}"]`)!
    expect(stickers().disabled).toBe(false)
    await pick(host, [jpeg()])
    expect(stickers().disabled).toBe(true)
    await pictures.load()
    expect(stickers().disabled).toBe(false)
  })

  it('marks the form unsent while it has photos, for an update not to reload it', async () => {
    await render()
    expect(host.querySelector('form')!.hasAttribute('data-unsent')).toBe(false)
    await pick(host, [jpeg()])
    expect(host.querySelector('form')!.hasAttribute('data-unsent')).toBe(true)
  })

  it('lets go of a picture still being read when the form goes', async () => {
    const pictures = stubPictures({ held: true })
    await render()
    await pick(host, [jpeg()])
    act(() => root.unmount())
    root = createRoot(host)
    await pictures.load()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture-1')
  })

  it('shows a comment’s photos under its words, and only words without photos', async () => {
    vi.mocked(fetchComments).mockResolvedValue({
      items: [comment('<p>Look</p>'), comment('<p>Nice</p>', [])],
      nextCursor: null,
    })
    await render()
    const items = host.querySelectorAll('ul > li')
    expect(items[0].querySelector(`img[src="${photo.smallUrl}"]`)).not.toBeNull()
    expect(items[0].textContent).toContain('Look')
    expect(items[1].querySelector('img[src^="https://example.org/media"]')).toBeNull()
  })
})

describe('Comments: under a post of a group of another server', () => {
  let host: HTMLDivElement
  let root: Root
  const elsewhere = { ...group, handle: '@g1@b.example', url: 'https://b.example/groups/g1' }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.mocked(fetchComments).mockResolvedValue({ items: [], nextCursor: null })
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  async function render(over: Partial<Post>) {
    await act(async () =>
      root.render(
        createElement(
          MyProfileContext,
          { value: store },
          createElement(
            MemoryRouter,
            null,
            createElement(Comments, {
              post: { ...post, author: elsewhere, wall: elsewhere, ...over } as Post,
              id: 'c',
              count: 0,
              onCountChange: () => {},
            }),
          ),
        ),
      ),
    )
  }

  it('takes photos too', async () => {
    await render({})
    expect(host.querySelector('input[type="file"]')).not.toBeNull()
  })

  it('takes words alone when its server takes no pictures from here', async () => {
    await render({ wordsOnly: true })
    expect(host.querySelector('textarea')).not.toBeNull()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Add photos' || b.getAttribute('aria-label') === 'Add photos')).toBe(false)
    expect(host.querySelector('input[type="file"]')).toBeNull()
  })

  it('leads someone not in the group to the group of that server, here', async () => {
    await render({ permissions: { ...post.permissions, comment: false } })
    const join = [...host.querySelectorAll('a')].find((a) => a.getAttribute('href')?.startsWith('/g/'))
    expect(join?.getAttribute('href')).toBe('/g/@g1@b.example')
  })
})

describe('Comments: the list', () => {
  let host: HTMLDivElement
  let root: Root
  let counted: number
  /** Requests for comments, each answered when a test says so. */
  let asked: { limit: number; cursor?: string | null; answer: (items: Comment[], nextCursor?: string) => Promise<void>; fail: () => Promise<void> }[]

  const comment = (n: number, over: Partial<Comment> = {}) =>
    ({
      id: `c-${String(n).padStart(2, '0')}`,
      postId: 'post-1',
      author: actor('lesia', 'person', 'Lesia'),
      writtenBy: null,
      content: `<p>Comment ${n}</p>`,
      media: [],
      createdAt: '2026-12-15T10:00:00.000Z',
      editedAt: null,
      likes: { count: 0, liked: false },
      reactions: { items: [] },
      permissions: { edit: false, delete: true },
      ...over,
    }) as Comment
  const shown = () => [...host.querySelectorAll('li')].map((item) => String(Number(item.id.match(/\d+$/)![0])))
  const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)
  const press = (label: string) => act(async () => (button(label) ?? expect.fail(`no button "${label}"`)).click())

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    counted = 0
    asked = []
    vi.mocked(fetchComments).mockImplementation(
      (_post, limit, cursor) =>
        new Promise((resolve, reject) =>
          asked.push({
            limit,
            cursor,
            answer: (items, nextCursor) => act(async () => resolve({ items, nextCursor: nextCursor ?? null })),
            fail: () => act(async () => reject(new Error('lost'))),
          }),
        ),
    )
    await act(async () =>
      root.render(
        createElement(
          MyProfileContext,
          { value: store },
          createElement(MemoryRouter, null, createElement(Comments, { post, id: 'c', count: 9, onCountChange: (by) => (counted += by) })),
        ),
      ),
    )
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.mocked(fetchComments).mockReset()
  })

  it('shows the latest few, oldest first, and earlier ones on request, once however often it is pressed', async () => {
    expect(host.textContent).toContain('Loading comments')
    await asked[0].answer([comment(9), comment(8), comment(7)], 'c-07')
    expect(shown()).toEqual(['7', '8', '9'])
    await press('Show earlier comments (6)')
    act(() => button('Show earlier comments (6)')!.click())
    expect(asked.map(({ limit, cursor }) => [limit, cursor ?? null])).toEqual([
      [3, null],
      [20, 'c-07'],
    ])
    await asked[1].answer([comment(7), comment(6), comment(5)])
    expect(shown()).toEqual(['5', '6', '7', '8', '9'])
    expect(host.textContent).not.toContain('earlier')
  })

  it('offers to try again, for the list and for earlier ones', async () => {
    await asked[0].fail()
    expect(host.textContent).toContain('load the comments')
    await press('Try again')
    await asked[1].answer([comment(9)], 'c-09')
    expect(shown()).toEqual(['9'])
    await press('Show earlier comments (8)')
    await asked[2].fail()
    await press("Couldn't load earlier ones. Try again")
    await asked[3].answer([comment(8)])
    expect(shown()).toEqual(['8', '9'])
  })

  it('keeps a comment sent while the list was loading, and shows it once', async () => {
    vi.mocked(postComment).mockResolvedValueOnce(comment(10))
    const field = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Comment 10')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => host.querySelector('form')!.requestSubmit())
    expect(counted).toBe(1)
    await asked[0].answer([comment(10), comment(9)])
    expect(shown()).toEqual(['9', '10'])

    vi.mocked(deleteComment).mockResolvedValueOnce(undefined)
    act(() => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="Delete comment by Lesia"]')].at(-1)!.click())
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent === 'Delete')!.click())
    expect(shown()).toEqual(['9'])
  })

  it('takes a deleted one out, for good, and an answer to it names it no more', async () => {
    const answer = comment(9, { replyTo: { id: 'c-08', author: actor('taras', 'person', 'Taras') } })
    await asked[0].answer([answer, comment(8, { author: actor('taras', 'person', 'Taras') })], 'c-08')
    expect(host.textContent).toContain('to Taras')
    await press('Show earlier comments (7)')
    vi.mocked(deleteComment).mockResolvedValueOnce(undefined)
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete comment by Taras"]')!.click())
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) => b.textContent === 'Delete')!.click())
    expect(shown()).toEqual(['9'])
    expect(host.textContent).not.toContain('to Taras')
    expect(counted).toBe(-1)
    await asked[1].answer([comment(7)])
    expect(shown()).toEqual(['7', '9'])
  })
})

describe('Comments: reactions', () => {
  let host: HTMLDivElement
  let root: Root
  const author = actor('lesia', 'person', 'Lesia')
  const elsewhere = { ...group, handle: '@g1@b.example', url: 'https://b.example/groups/g1' }
  const comment = (reactions: { emoji: string; count: number; mine: boolean }[] = []) => ({
    id: 'c-1',
    postId: 'post-1',
    author,
    writtenBy: null,
    content: '<p>Привіт</p>',
    media: [],
    createdAt: '2026-12-15T10:00:00.000Z',
    editedAt: null,
    likes: { count: 0, liked: false },
    reactions: { items: reactions },
    permissions: { edit: false, delete: false },
  })

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    vi.mocked(setReaction).mockReset()
    vi.mocked(fetchReactors).mockResolvedValue({ items: [], nextCursor: null })
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  async function render(items: ReturnType<typeof comment>[], wall: typeof author | typeof elsewhere = author, over: Partial<Post> = {}) {
    vi.mocked(fetchComments).mockResolvedValue({ items, nextCursor: null })
    await act(async () =>
      root.render(
        createElement(
          MyProfileContext,
          { value: store },
          createElement(
            MemoryRouter,
            null,
            createElement(Comments, { post: { ...post, wall, author: wall, ...over } as Post, id: 'c', count: items.length, onCountChange: () => {} }),
          ),
        ),
      ),
    )
  }
  const reactButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="React"]')
  const chips = () =>
    [...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="Reactions"] button')].map((b) => ({
      text: b.textContent,
      pressed: b.getAttribute('aria-pressed'),
    }))

  it('reacts from the quick row the button beside like opens', async () => {
    vi.mocked(setReaction).mockResolvedValue({ items: [{ emoji: '🔥', count: 1, mine: true }] })
    await render([comment()])
    expect(reactButton()).not.toBeNull()
    await act(async () => reactButton()!.click())
    const quick = document.querySelector('dialog[aria-label="Reactions"] [role="group"]')!
    expect([...quick.querySelectorAll('button')].slice(0, 6).map((b) => b.textContent)).toEqual(['👍', '❤️', '😂', '😮', '😢', '🔥'])
    await act(async () => [...quick.querySelectorAll('button')].find((b) => b.textContent === '🔥')!.click())
    expect(setReaction).toHaveBeenCalledWith('c-1', '🔥')
    expect(document.querySelector('dialog[aria-label="Reactions"]')).toBeNull()
    expect(chips()).toEqual([{ text: '🔥1', pressed: 'true' }])
  })

  // An empty count kept room after the heart: the dot before React sat off-centre.
  it('keeps no empty room after the heart at no likes, so the dot before React sits in the middle', async () => {
    await render([comment(), { ...comment(), id: 'c-2', likes: { count: 3, liked: false } }])
    const likes = [...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].filter((b) => b.getAttribute('aria-label')?.startsWith('Like'))
    expect(likes.map((b) => b.textContent)).toEqual(['', '3'])
    expect(likes[0].querySelectorAll('span')).toHaveLength(0)
  })

  it('opens every emoji from the chevron', async () => {
    await render([comment()])
    await act(async () => reactButton()!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('dialog[aria-label="Reactions"] button[aria-label="More emoji"]')!.click())
    expect(document.querySelector('dialog[aria-label="Reactions"] input[type="search"]')).not.toBeNull()
  })

  it('takes back the viewer\'s own reaction from its chip', async () => {
    vi.mocked(setReaction).mockResolvedValue({ items: [] })
    await render([comment([{ emoji: '👍', count: 2, mine: true }, { emoji: '😂', count: 1, mine: false }])])
    expect(chips()).toEqual([
      { text: '👍2', pressed: 'true' },
      { text: '😂1', pressed: 'false' },
    ])
    await act(async () => host.querySelector<HTMLButtonElement>('ul[aria-label="Reactions"] button')!.click())
    expect(setReaction).toHaveBeenLastCalledWith('c-1', null)
  })

  it('reacts under a group of another server', async () => {
    await render([comment()], elsewhere)
    expect(reactButton()).not.toBeNull()
  })

  it('edits the viewer’s own comment in its place, keeping the words when it fails', async () => {
    const mine = { ...comment(), content: '<p>Привіт<br>усім</p><p>Бувайте</p>', permissions: { edit: true, delete: true } }
    await render([mine])
    const press = (label: string) =>
      act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
    await press('Edit')
    const field = host.querySelector<HTMLTextAreaElement>('li textarea')!
    expect(field.value).toBe('Привіт\nусім\n\nБувайте')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Вітаю')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    vi.mocked(editWords).mockRejectedValueOnce(new Error('no'))
    await press('Save')
    expect(field.value).toBe('Вітаю')
    expect(host.querySelector('li form [role="status"]')?.textContent).not.toBe('')
    vi.mocked(editWords).mockResolvedValueOnce({ ...post, id: 'c-1', content: '<p>Вітаю</p>', editedAt: '2026-12-15T11:00:00.000Z' } as Post)
    await press('Save')
    expect(editWords).toHaveBeenLastCalledWith('c-1', 'Вітаю')
    expect(host.querySelector('li textarea')).toBeNull()
    expect(host.querySelector('li')!.textContent).toContain('Вітаю')
    expect(host.querySelector('li')!.textContent).toContain('edited')
  })

  it('shows reactions but takes none where its server takes none from here', async () => {
    await render([comment([{ emoji: '👍', count: 1, mine: false }])], elsewhere, { wordsOnly: true })
    expect(reactButton()).toBeNull()
    expect(chips()).toEqual([{ text: '👍1', pressed: 'false' }])
    const chip = host.querySelector<HTMLButtonElement>('ul[aria-label="Reactions"] button')!
    expect(chip.getAttribute('aria-disabled')).toBe('true')
    await act(async () => chip.click())
    expect(setReaction).not.toHaveBeenCalled()
  })

  it('lists everyone who reacted, a page at a time', async () => {
    const [taras, petro] = [actor('taras', 'person', 'Taras'), actor('petro', 'person', 'Petro')]
    vi.mocked(fetchReactors)
      .mockResolvedValueOnce({ items: [{ actor: taras, emoji: '👍' }], nextCursor: 'taras' })
      .mockResolvedValueOnce({ items: [{ actor: petro, emoji: '😂' }], nextCursor: null })
    await render([comment([{ emoji: '👍', count: 1, mine: false }, { emoji: '😂', count: 1, mine: false }])])
    const chip = host.querySelector<HTMLButtonElement>('ul[aria-label="Reactions"] button')!
    await act(async () => chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    const sheet = () => document.querySelector('dialog[aria-label="Who reacted"]')!
    const listed = () => [...sheet().querySelectorAll('li')].map((li) => li.textContent)
    await vi.waitFor(() => expect(listed()).toEqual(['TTaras👍']))
    const more = () => [...sheet().querySelectorAll('button')].find((b) => b.textContent === 'Show more')
    await act(async () => more()!.click())
    expect(fetchReactors).toHaveBeenLastCalledWith('c-1', 'taras')
    await vi.waitFor(() => expect(listed()).toEqual(['TTaras👍', 'PPetro😂']))
    expect(more()).toBeUndefined()
  })
})
