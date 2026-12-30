import type { Comment } from '@pletyvo/types'
import { describe, expect, it } from 'vitest'
import { mergeComments } from './comments'

const c = (id: string) => ({ id }) as Comment

describe('mergeComments', () => {
  it('keeps each comment once, oldest first', () => {
    // A was sent while the list failed to load; B, C and D came later.
    const merged = mergeComments([c('0004-a')], [c('0007-d'), c('0006-c'), c('0005-b'), c('0004-a')])
    expect(merged.map((x) => x.id)).toEqual(['0004-a', '0005-b', '0006-c', '0007-d'])
  })

  it('puts an earlier page before what is shown', () => {
    const merged = mergeComments([c('0005'), c('0006')], [c('0002'), c('0001')])
    expect(merged.map((x) => x.id)).toEqual(['0001', '0002', '0005', '0006'])
  })
})
