/** How far a finger moves sideways before it turns the page. */
export const SWIPE_STEP = 48

/** How far down a picture is pulled before letting go closes the viewer. */
export const PULL_TO_CLOSE = 96

/** Which way a drag is going, decided once it has moved a little. */
export type DragAxis = 'x' | 'y'

/** Movement under this many pixels doesn't pick an axis yet. */
const AXIS_SLOP = 8

/**
 * The axis of a drag that has moved `dx` and `dy` so far, or null while it is
 * too short to tell. Up counts as nothing: only a pull down closes.
 */
export function dragAxis(dx: number, dy: number): DragAxis | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_SLOP) return null
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
}

/** What letting go after a drag does. */
export type DragResult = 'next' | 'previous' | 'close' | 'none'

/**
 * The outcome of a drag along `axis` that ended `dx`, `dy` from where it
 * started, on picture `index` of `count`. There is no wrapping: the first
 * picture has nothing before it, the last nothing after.
 */
export function dragResult(axis: DragAxis | null, dx: number, dy: number, index: number, count: number): DragResult {
  if (axis === 'y') return dy >= PULL_TO_CLOSE ? 'close' : 'none'
  if (axis !== 'x' || Math.abs(dx) < SWIPE_STEP) return 'none'
  if (dx < 0) return index < count - 1 ? 'next' : 'none'
  return index > 0 ? 'previous' : 'none'
}

/**
 * How far the picture follows the finger: fully toward a neighbour, a third
 * of the way past the first or last one (so it gives, but plainly won't go),
 * and down only.
 */
export function dragOffset(axis: DragAxis | null, dx: number, dy: number, index: number, count: number) {
  if (axis === 'y') return { x: 0, y: Math.max(0, dy) }
  if (axis !== 'x') return { x: 0, y: 0 }
  const blocked = (dx > 0 && index === 0) || (dx < 0 && index === count - 1)
  return { x: blocked ? dx / 3 : dx, y: 0 }
}
