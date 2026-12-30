import { describe, expect, it } from 'vitest'
import { withSection } from './myProfile'

describe('withSection', () => {
  it('hides a block', () => {
    expect(withSection(['about', 'music', 'quote', 'wall'], 'music', false)).toEqual(['about', 'quote', 'wall'])
  })

  it('puts a block shown again back in its usual place', () => {
    expect(withSection(['about', 'links', 'quote', 'wall'], 'music', true)).toEqual([
      'about',
      'links',
      'music',
      'quote',
      'wall',
    ])
    expect(withSection(['wall', 'about'], 'quote', true)).toEqual(['quote', 'wall', 'about'])
  })

  it('never lists a block twice', () => {
    expect(withSection(['about', 'music', 'wall'], 'music', true)).toEqual(['about', 'music', 'wall'])
  })
})
