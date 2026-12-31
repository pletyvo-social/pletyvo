import { describe, expect, it } from 'vitest'
import {
  DOUBLE_TAP_TIME,
  DOUBLE_TAP_ZOOM,
  doubleTapZoom,
  dragAxis,
  dragOffset,
  dragResult,
  FLICK,
  isDoubleTap,
  MAX_ZOOM,
  NO_ZOOM,
  panZoom,
  pinchZoom,
  PULL_TO_CLOSE,
  settleZoom,
  SWIPE_STEP,
} from './photoGesture'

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

  it('takes a flick for a long drag', () => {
    expect(dragResult('x', -20, 0, 1, 3, -FLICK)).toBe('next')
    expect(dragResult('x', 20, 0, 1, 3, FLICK)).toBe('previous')
    expect(dragResult('y', 0, 20, 0, 1, FLICK)).toBe('close')
    expect(dragResult('x', -20, 0, 1, 3, -FLICK / 2)).toBe('none')
  })

  it('stays when the finger flicks back', () => {
    expect(dragResult('x', -200, 0, 1, 3, FLICK)).toBe('none')
    expect(dragResult('y', 0, 200, 0, 1, -FLICK)).toBe('none')
    expect(dragResult('y', 0, -20, 0, 1, FLICK)).toBe('none')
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

// A 400 × 300 picture in a 400 × 600 frame, as a wide photo on a phone.
const bounds = { frame: { width: 400, height: 600 }, picture: { width: 400, height: 300 } }

describe('pinchZoom', () => {
  it('grows with the fingers and keeps the point between them under them', () => {
    // Fingers 100 px apart, 100 px right of the middle, then 200 px apart there.
    expect(pinchZoom(NO_ZOOM, { x: 100, y: 0 }, 100, { x: 100, y: 0 }, 200)).toEqual({ scale: 2, x: -100, y: 0 })
  })

  it('carries the picture along when the fingers move together', () => {
    expect(pinchZoom({ scale: 2, x: 0, y: 0 }, { x: 0, y: 0 }, 100, { x: 30, y: -20 }, 100)).toEqual({
      scale: 2,
      x: 30,
      y: -20,
    })
  })

  it(`stops at ${MAX_ZOOM} times`, () => {
    expect(pinchZoom(NO_ZOOM, { x: 0, y: 0 }, 10, { x: 0, y: 0 }, 1000).scale).toBe(MAX_ZOOM)
  })
})

describe('settleZoom', () => {
  it('lets the picture spring back whole when pinched smaller, or hardly larger', () => {
    expect(settleZoom({ scale: 0.7, x: 12, y: 4 }, bounds)).toEqual(NO_ZOOM)
    expect(settleZoom({ scale: 1.05, x: 12, y: 4 }, bounds)).toEqual(NO_ZOOM)
  })

  it('brings an edge back to the frame, and centres what is smaller than it', () => {
    // At 2×: 800 × 600, so 200 px of room each side, none up or down.
    expect(settleZoom({ scale: 2, x: 350, y: 80 }, bounds)).toEqual({ scale: 2, x: 200, y: 0 })
  })
})

describe('panZoom', () => {
  it('follows the finger as far as the edges', () => {
    expect(panZoom({ scale: 3, x: 0, y: 0 }, -150, 100, bounds)).toEqual({ scale: 3, x: -150, y: 100 })
    // At 3×: 1200 × 900, 400 px of room each side, 150 up and down.
    expect(panZoom({ scale: 3, x: 0, y: 0 }, -900, 400, bounds)).toEqual({ scale: 3, x: -400, y: 150 })
  })
})

describe('doubleTapZoom', () => {
  it(`zooms in ${DOUBLE_TAP_ZOOM} times on the point tapped`, () => {
    expect(doubleTapZoom(NO_ZOOM, { x: 40, y: 20 }, bounds)).toEqual({
      scale: DOUBLE_TAP_ZOOM,
      x: 40 * (1 - DOUBLE_TAP_ZOOM),
      y: 20 * (1 - DOUBLE_TAP_ZOOM),
    })
  })

  it('stays inside the edges near a corner', () => {
    // At 2.5×: 1000 × 750, 300 px of room each side, 75 up and down.
    expect(doubleTapZoom(NO_ZOOM, { x: -190, y: 140 }, bounds)).toEqual({ scale: 2.5, x: 285, y: -75 })
  })

  it('zooms out when zoomed in', () => {
    expect(doubleTapZoom({ scale: 3, x: 100, y: 0 }, { x: 0, y: 0 }, bounds)).toEqual(NO_ZOOM)
  })
})

describe('isDoubleTap', () => {
  const first = { x: 100, y: 100, time: 1000 }

  it('is a second tap soon after and near the first', () => {
    expect(isDoubleTap(first, { x: 110, y: 95, time: 1000 + DOUBLE_TAP_TIME })).toBe(true)
  })

  it('is not one too late, too far, or alone', () => {
    expect(isDoubleTap(first, { x: 100, y: 100, time: 1001 + DOUBLE_TAP_TIME })).toBe(false)
    expect(isDoubleTap(first, { x: 180, y: 100, time: 1100 })).toBe(false)
    expect(isDoubleTap(null, first)).toBe(false)
  })
})
