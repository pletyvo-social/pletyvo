import { describe, expect, it } from 'vitest'
import { dragAxis, dragOffset, dragResult, PULL_TO_CLOSE, SWIPE_STEP } from './photoGesture'

describe('dragAxis', () => {
  it('waits until the finger has moved a little', () => {
    expect(dragAxis(3, 4)).toBeNull()
  })

  it('picks the way it moved most', () => {
    expect(dragAxis(-30, 10)).toBe('x')
    expect(dragAxis(5, 40)).toBe('y')
  })
})

describe('dragResult', () => {
  it('turns to the next or previous picture after a long enough swipe', () => {
    expect(dragResult('x', -SWIPE_STEP, 0, 1, 3)).toBe('next')
    expect(dragResult('x', SWIPE_STEP, 0, 1, 3)).toBe('previous')
    expect(dragResult('x', -(SWIPE_STEP - 1), 0, 1, 3)).toBe('none')
  })

  it("doesn't wrap past the first or last picture", () => {
    expect(dragResult('x', 200, 0, 0, 3)).toBe('none')
    expect(dragResult('x', -200, 0, 2, 3)).toBe('none')
  })

  it('closes only when pulled far enough down', () => {
    expect(dragResult('y', 0, PULL_TO_CLOSE, 0, 1)).toBe('close')
    expect(dragResult('y', 0, PULL_TO_CLOSE - 1, 0, 1)).toBe('none')
    expect(dragResult('y', 0, -300, 0, 1)).toBe('none')
  })

  it('does nothing for a tap', () => {
    expect(dragResult(null, 2, 2, 0, 3)).toBe('none')
  })
})

describe('dragOffset', () => {
  it('follows the finger toward a neighbour, and gives only a little past the ends', () => {
    expect(dragOffset('x', -90, 12, 0, 3)).toEqual({ x: -90, y: 0 })
    expect(dragOffset('x', 90, 0, 0, 3)).toEqual({ x: 30, y: 0 })
  })

  it('moves down only', () => {
    expect(dragOffset('y', 8, 50, 0, 1)).toEqual({ x: 0, y: 50 })
    expect(dragOffset('y', 0, -50, 0, 1)).toEqual({ x: 0, y: 0 })
  })
})
