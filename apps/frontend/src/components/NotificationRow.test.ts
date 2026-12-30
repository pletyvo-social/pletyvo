import type { ActorSummary, NotificationView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { NotificationRow } from './NotificationRow'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const olena: ActorSummary = {
  id: 'u1',
  type: 'person',
  username: 'olena',
  handle: '@olena@example.org',
  displayName: 'Olena',
  verified: false,
  url: 'https://example.org/u/olena',
  avatar: null,
  persona: null,
}

const like = (over: Partial<NotificationView>): NotificationView => ({
  id: '0190a1b2-0000-7000-8000-000000000001',
  type: 'like',
  actors: [olena],
  actorCount: 1,
  post: { id: 'p', excerpt: 'The post text', wall: olena },
  comment: null,
  group: null,
  friendship: null,
  emoji: null,
  read: true,
  createdAt: '2026-12-12T10:00:00.000Z',
  ...over,
})

describe('NotificationRow likes', () => {
  let root: Root
  let host: HTMLDivElement

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const show = (view: NotificationView) =>
    act(() => {
      root.render(
        createElement(MemoryRouter, null, createElement('ul', null, createElement(NotificationRow, { view, myHandle: '@me@example.org' }))),
      )
    })

  it('shows the start of the comment when a comment was liked', () => {
    show(like({ comment: { id: 'c', excerpt: 'The comment text' } }))
    expect(host.textContent).toContain('liked your comment')
    expect(host.textContent).toContain('The comment text')
    expect(host.textContent).not.toContain('The post text')
  })

  it('shows the start of the post when a post was liked', () => {
    show(like({}))
    expect(host.textContent).toContain('liked your post')
    expect(host.textContent).toContain('The post text')
  })

  it('says why a post failed, and gives back what it said', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }))
    show(like({ type: 'post_failed', post: null, failedPost: { text: 'My words', reason: 'INVALID_VIDEO' } }))
    expect(host.textContent).toContain('Your post wasn’t published')
    expect(host.textContent).toContain('A video in it can’t be read.')
    await act(async () => host.querySelector('button')!.click())
    expect(writeText).toHaveBeenCalledWith('My words')
    vi.unstubAllGlobals()
  })
})
