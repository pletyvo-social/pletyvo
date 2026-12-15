import { describe, expect, it } from 'vitest'
import type { Post } from './posts'
import { withNewPost } from './usePosts'

const post = (id: string, pinned = false) => ({ id, pinned }) as Post

describe('withNewPost', () => {
  it('puts a new post on top', () => {
    expect(withNewPost([post('b'), post('a')], post('c')).map((p) => p.id)).toEqual(['c', 'b', 'a'])
  })

  it('keeps the pinned post above a new one, on a group’s wall', () => {
    expect(withNewPost([post('p', true), post('b')], post('c'), true).map((p) => p.id)).toEqual(['p', 'c', 'b'])
  })

  it('puts a new post above a group post pinned in its group, in the feed', () => {
    expect(withNewPost([post('p', true), post('b')], post('c')).map((p) => p.id)).toEqual(['c', 'p', 'b'])
  })

  it('puts a new pinned post on top', () => {
    expect(withNewPost([post('b')], post('c', true)).map((p) => p.id)).toEqual(['c', 'b'])
  })
})
