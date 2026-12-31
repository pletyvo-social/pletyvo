/*
 * What fingers do to a picture shown whole: swipes, pulls, pinches and taps,
 * as numbers. On a phone these run on the thread that draws, so each is
 * marked as a worklet (react-native-worklets), and stands below those it
 * calls, since a worklet takes them along as it is made; elsewhere the mark
 * means nothing.
 */

/** How far a finger moves sideways before it turns the page. */
export const SWIPE_STEP = 48

/** How far down a picture is pulled before letting go closes the viewer. */
export const PULL_TO_CLOSE = 96

/** A finger that lifts at this many pixels a millisecond, or faster, flicks: that counts as a long way. */
export const FLICK = 0.4

/** Which way a drag is going, decided once it has moved a little. */
export type DragAxis = 'x' | 'y'

/** Movement under this many pixels doesn't pick an axis yet. */
const AXIS_SLOP = 8

/**
 * The axis of a drag that has moved `dx` and `dy` so far, or null while it is
 * too short to tell. Up counts as nothing: only a pull down closes.
 */
export function dragAxis(dx: number, dy: number): DragAxis | null {
  'worklet'
  if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_SLOP) return null
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
}

/** What letting go after a drag does. */
export type DragResult = 'next' | 'previous' | 'close' | 'none'

/** Whether a drag went `way` far enough, or was flicked that way; flicked back, it didn't. */
function wentFar(way: number, enough: number, speed: number): boolean {
  'worklet'
  if (speed <= -FLICK) return false
  return way >= enough || (way > 0 && speed >= FLICK)
}

/**
 * The outcome of a drag along `axis` that ended `dx`, `dy` from where it
 * started, on picture `index` of `count`. There is no wrapping: the first
 * picture has nothing before it, the last nothing after. `speed`: how fast
 * the finger moved along the axis as it lifted, in pixels a millisecond,
 * where that is known.
 */
export function dragResult(
  axis: DragAxis | null,
  dx: number,
  dy: number,
  index: number,
  count: number,
  speed = 0,
): DragResult {
  'worklet'
  if (axis === 'y') return wentFar(dy, PULL_TO_CLOSE, speed) ? 'close' : 'none'
  if (axis !== 'x') return 'none'
  if (wentFar(-dx, SWIPE_STEP, -speed)) return index < count - 1 ? 'next' : 'none'
  if (wentFar(dx, SWIPE_STEP, speed)) return index > 0 ? 'previous' : 'none'
  return 'none'
}

/**
 * How far the picture follows the finger: fully toward a neighbour, a third
 * of the way past the first or last one (so it gives, but plainly won't go),
 * and down only.
 */
export function dragOffset(axis: DragAxis | null, dx: number, dy: number, index: number, count: number) {
  'worklet'
  if (axis === 'y') return { x: 0, y: Math.max(0, dy) }
  if (axis !== 'x') return { x: 0, y: 0 }
  const blocked = (dx > 0 && index === 0) || (dx < 0 && index === count - 1)
  return { x: blocked ? dx / 3 : dx, y: 0 }
}

/** A point from the middle of the frame, where the middle of a picture is when it isn't moved. */
export type Point = { x: number; y: number }

/** How big a picture is drawn, and how far its middle is moved from the frame's, in pixels. */
export type Zoom = { scale: number; x: number; y: number }

/** A picture as it opens: whole and in the middle. */
export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 }

/** The most a picture is zoomed in. */
export const MAX_ZOOM = 4

/** How much a double tap zooms in. */
export const DOUBLE_TAP_ZOOM = 2.5

/** Two taps at most this many milliseconds apart make a double tap. */
export const DOUBLE_TAP_TIME = 300

/** How far apart, in pixels, the two taps of a double tap can be. */
const DOUBLE_TAP_DISTANCE = 32

/** Pinched smaller than whole, a picture goes down to this, then springs back on letting go. */
const MIN_PINCH = 0.5

/**
 * Zoomed in less than this, letting go makes the picture whole again: a slip
 * of the fingers shouldn't leave it all but whole, with swipes moving it
 * instead of turning the page.
 */
const MIN_ZOOMED = 1.1

/** The frame, and the picture in it at its whole size. */
export type Bounds = {
  frame: { width: number; height: number }
  picture: { width: number; height: number }
}

/** One tap: where and when. */
export type Tap = { x: number; y: number; time: number }

/** `value` within `min` and `max`; never -0, which reads as 0 anyway. */
function clamp(value: number, min: number, max: number): number {
  'worklet'
  return Math.min(Math.max(value, min), max) + 0
}

/** `start` drawn at `scale` instead, with the point of the picture that was at `from` now at `to`. */
function zoomAround(start: Zoom, from: Point, to: Point, scale: number): Zoom {
  'worklet'
  const grow = scale / start.scale
  return { scale, x: to.x - (from.x - start.x) * grow, y: to.y - (from.y - start.y) * grow }
}

/**
 * Keeps a zoomed picture's edges outside the frame, so no dark shows between
 * them; along a side where it is smaller than the frame, it stays centred.
 */
function clampPan(zoom: Zoom, { frame, picture }: Bounds): Zoom {
  'worklet'
  const roomX = Math.max(0, (picture.width * zoom.scale - frame.width) / 2)
  const roomY = Math.max(0, (picture.height * zoom.scale - frame.height) / 2)
  return { scale: zoom.scale, x: clamp(zoom.x, -roomX, roomX), y: clamp(zoom.y, -roomY, roomY) }
}

/**
 * The zoom while two fingers pinch: the picture grows as they move apart
 * from `fromDistance` to `toDistance`, and the point that was between them
 * (`from`) follows them (`to`).
 */
export function pinchZoom(start: Zoom, from: Point, fromDistance: number, to: Point, toDistance: number): Zoom {
  'worklet'
  const scale = clamp((start.scale * toDistance) / Math.max(fromDistance, 1), MIN_PINCH, MAX_ZOOM)
  return zoomAround(start, from, to, scale)
}

/** Where a pinch comes to rest once the fingers lift: whole, or zoomed with no edge pulled inside the frame. */
export function settleZoom(zoom: Zoom, bounds: Bounds): Zoom {
  'worklet'
  return zoom.scale < MIN_ZOOMED ? NO_ZOOM : clampPan(zoom, bounds)
}

/** A zoomed picture moved by one finger, `dx` and `dy` from where it was when the finger landed. */
export function panZoom(start: Zoom, dx: number, dy: number, bounds: Bounds): Zoom {
  'worklet'
  return clampPan({ ...start, x: start.x + dx, y: start.y + dy }, bounds)
}

/** A double tap at `at`: zooms in there, or out again when zoomed in. */
export function doubleTapZoom(zoom: Zoom, at: Point, bounds: Bounds): Zoom {
  'worklet'
  if (zoom.scale > 1) return NO_ZOOM
  return clampPan(zoomAround(NO_ZOOM, at, at, DOUBLE_TAP_ZOOM), bounds)
}

/** Whether `second` comes soon enough after `first`, and near enough, to make a double tap. */
export function isDoubleTap(first: Tap | null, second: Tap): boolean {
  'worklet'
  if (!first) return false
  return (
    second.time - first.time <= DOUBLE_TAP_TIME &&
    Math.hypot(second.x - first.x, second.y - first.y) <= DOUBLE_TAP_DISTANCE
  )
}
