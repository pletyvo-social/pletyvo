import { describe, expect, it } from 'vitest'
import type { Post } from './posts'
import { withNewPost, withPinChange } from './usePosts'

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

describe('withPinChange', () => {
  const on = (id: string, wall: string, pinned = false) => ({ id, pinned, wall: { id: wall } }) as Post

  it('takes the pin from the group’s other posts, and leaves other walls alone', () => {
    const shown = [on('a', 'g1', true), on('b', 'g1'), on('c', 'g2', true)]
    expect(withPinChange(shown, on('b', 'g1', true)).map((p) => [p.id, p.pinned])).toEqual([
      ['a', false],
      ['b', true],
      ['c', true],
    ])
  })

  it('unpins only the post itself', () => {
    const shown = [on('a', 'g1', true), on('c', 'g2', true)]
    expect(withPinChange(shown, on('a', 'g1', false)).map((p) => p.pinned)).toEqual([false, true])
  })
})
