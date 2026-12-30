import { describe, expect, it } from 'vitest'
import { friendsCountAfter } from './friends'

describe('friendsCountAfter', () => {
  it('counts the viewer in when they become friends, and out when they stop', () => {
    expect(friendsCountAfter(3, 'incoming', 'friends')).toBe(4)
    expect(friendsCountAfter(3, 'friends', 'none')).toBe(2)
    expect(friendsCountAfter(3, 'none', 'requested')).toBe(3)
    expect(friendsCountAfter(3, 'friends', 'friends')).toBe(3)
  })

  it('never goes below zero, when the count was read before the friendship', () => {
    expect(friendsCountAfter(0, 'friends', 'none')).toBe(0)
  })
})
