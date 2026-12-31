import {
  type Bounds,
  DOUBLE_TAP_TIME,
  doubleTapZoom,
  type DragAxis,
  dragAxis,
  dragOffset,
  dragResult,
  isDoubleTap,
  NO_ZOOM,
  panZoom,
  pinchZoom,
  type Point,
  settleZoom,
  type Tap,
  type Zoom,
} from '@pletyvo/core/photoGesture'
import { useEffect } from 'react'
import { type TouchData, useManualGesture } from 'react-native-gesture-handler'
import { cancelAnimation, Easing, type SharedValue, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

/*
 * What fingers do in the photo viewer, on the thread that draws. The rules
 * themselves are the web app's (core/photoGesture.ts). A worklet keeps what
 * it calls from the moment it is made: that has to stand above it.
 */

export type Size = { width: number; height: number }

/** Between a photo and the next one. */
export const GAP = 16

/** Where a finger was, and when. */
type Moment = Point & { time: number }

/** What the fingers on the photo are doing. */
type Doing =
  | { kind: 'nothing' }
  /** One finger on a whole photo. `strip` and `pull`: how far these still were from their place as it landed. */
  | { kind: 'drag'; from: Point; axis: DragAxis | null; strip: number; pull: number; track: Moment[] }
  | { kind: 'pinch'; start: Zoom; middle: Point; distance: number }
  /** One finger on an enlarged photo. */
  | { kind: 'pan'; start: Zoom; from: Point }

/** The finger's way in the last moments says how fast it was when it lifted. */
const TRACKED = 100

const BACK = { duration: 400, dampingRatio: 1, overshootClamping: true }
const EASE = { duration: 250, easing: Easing.bezier(0.23, 1, 0.32, 1) }

const middleOf = (a: Point, b: Point): Point => {
  'worklet'
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}
const distanceOf = (a: Point, b: Point): number => {
  'worklet'
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** How fast the finger goes as it lifts, in points a millisecond. */
const speedOf = (track: Moment[], last: Moment, along: DragAxis): number => {
  'worklet'
  const first = track.find(({ time }) => last.time - time <= TRACKED)
  return first && last.time > first.time ? (last[along] - first[along]) / (last.time - first.time) : 0
}

type Props = {
  /** The photo in view, of how many. */
  index: number
  count: number
  /** What the photos are shown in, and the size of the one in view when it is whole. */
  frame: Size
  picture: Size
  /** Another photo came into view. */
  onTurn: (index: number) => void
  /** By pulling the photo down, or by a tap beside it. */
  onClose: (pulled: boolean) => void
}

export type PhotoHand = {
  gesture: ReturnType<typeof useManualGesture>
  /** How far the row of photos is moved sideways, and all of it down. */
  strip: SharedValue<number>
  pull: SharedValue<number>
  /** How the photo in view is enlarged. */
  zoom: SharedValue<Zoom>
  turnTo: (index: number) => void
}

export function usePhotoHand({ index, count, frame, picture, onTurn, onClose }: Props): PhotoHand {
  const strip = useSharedValue(-index * (frame.width + GAP))
  const pull = useSharedValue(0)
  const zoom = useSharedValue<Zoom>(NO_ZOOM)
  /** The zoom that it comes to rest at: `zoom` may still be on its way there. */
  const rest = useSharedValue<Zoom>(NO_ZOOM)
  /** The photo in view: React hears of it a little later. */
  const at = useSharedValue(index)
  const bounds = useSharedValue<Bounds>({ frame, picture })
  const doing = useSharedValue<Doing>({ kind: 'nothing' })
  const tap = useSharedValue<(Tap & { onPhoto: boolean }) | null>(null)
  const lastTap = useSharedValue<Tap | null>(null)
  const closing = useSharedValue(false)

  const placeOf = (photo: number) => {
    'worklet'
    return -photo * (bounds.get().frame.width + GAP)
  }
  /** The place of a finger, from the middle of the frame. */
  const fromMiddle = ({ x, y }: Point): Point => {
    'worklet'
    const { width, height } = bounds.get().frame
    return { x: x - width / 2, y: y - height / 2 }
  }
  const ease = (next: Zoom) => {
    'worklet'
    rest.set(next)
    zoom.set(withTiming(next, EASE))
  }
  const comeBack = () => {
    'worklet'
    strip.set(withSpring(placeOf(at.get()), BACK))
    pull.set(withSpring(0, BACK))
  }
  const turn = (next: number, speed = 0) => {
    'worklet'
    at.set(next)
    rest.set(NO_ZOOM)
    zoom.set(NO_ZOOM)
    strip.set(withSpring(placeOf(next), { ...BACK, velocity: speed * 1000 }))
    pull.set(withSpring(0, BACK))
  }
  const close = (pulled: boolean) => {
    'worklet'
    closing.set(true)
    scheduleOnRN(onClose, pulled)
  }

  /** These fingers are on the photo now. What they find moving stops under them. */
  const hold = (fingers: Point[]) => {
    'worklet'
    if (fingers.length >= 2) {
      const [a, b] = fingers.map(fromMiddle)
      comeBack()
      cancelAnimation(zoom)
      doing.set({ kind: 'pinch', start: zoom.get(), middle: middleOf(a, b), distance: distanceOf(a, b) })
    } else if (rest.get().scale > 1) {
      cancelAnimation(zoom)
      doing.set({ kind: 'pan', start: zoom.get(), from: fingers[0] })
    } else {
      cancelAnimation(strip)
      cancelAnimation(pull)
      const { x, y } = fingers[0]
      doing.set({
        kind: 'drag',
        from: { x, y },
        axis: null,
        strip: strip.get() - placeOf(at.get()),
        pull: pull.get(),
        track: [{ x, y, time: Date.now() }],
      })
    }
  }

  const down = (fingers: TouchData[]) => {
    'worklet'
    if (closing.get()) return
    const [{ x, y }] = fingers
    if (fingers.length > 1) tap.set(null)
    else {
      const { picture: whole } = bounds.get()
      const { scale, ...moved } = rest.get()
      const place = fromMiddle({ x, y })
      const onPhoto =
        Math.abs(place.x - moved.x) <= (whole.width * scale) / 2 && Math.abs(place.y - moved.y) <= (whole.height * scale) / 2
      tap.set({ x, y, time: Date.now(), onPhoto })
    }
    hold(fingers)
  }

  const move = (fingers: TouchData[]) => {
    'worklet'
    const now = doing.get()
    if (now.kind === 'pinch') {
      if (fingers.length < 2) return
      const [a, b] = fingers.map(fromMiddle)
      zoom.set(pinchZoom(now.start, now.middle, now.distance, middleOf(a, b), distanceOf(a, b)))
    } else if (now.kind !== 'nothing') {
      const { x, y } = fingers[0]
      const [dx, dy] = [x - now.from.x, y - now.from.y]
      if (dragAxis(dx, dy)) tap.set(null)
      if (now.kind === 'pan') return zoom.set(panZoom(now.start, dx, dy, bounds.get()))
      const time = Date.now()
      const axis = now.axis ?? dragAxis(dx, dy)
      doing.set({ ...now, axis, track: [...now.track.filter((each) => time - each.time <= TRACKED), { x, y, time }] })
      const offset = dragOffset(axis, dx, dy, at.get(), count)
      strip.set(placeOf(at.get()) + now.strip + offset.x)
      pull.set(Math.max(0, now.pull + offset.y))
    }
  }

  const tapped = ({ x, y }: Point) => {
    'worklet'
    const time = Date.now()
    const begun = tap.get()
    const before = lastTap.get()
    tap.set(null)
    lastTap.set(null)
    if (!begun || time - begun.time > DOUBLE_TAP_TIME || closing.get()) return
    if (!begun.onPhoto) {
      if (rest.get().scale === 1) close(false)
    } else if (isDoubleTap(before, { x, y, time })) {
      ease(doubleTapZoom(rest.get(), fromMiddle({ x, y }), bounds.get()))
    } else lastTap.set({ x, y, time })
  }

  /** Where a finger lifts counts: between two moves it may have gone far. */
  const up = (lifted: TouchData, left: TouchData[]) => {
    'worklet'
    const now = doing.get()
    if (now.kind === 'drag') {
      const last = { x: lifted.x, y: lifted.y, time: Date.now() }
      const [dx, dy] = [last.x - now.from.x, last.y - now.from.y]
      const axis = now.axis ?? dragAxis(dx, dy)
      if (axis) tap.set(null)
      const speed = axis ? speedOf(now.track, last, axis) : 0
      const result = dragResult(axis, dx, dy, at.get(), count, speed)
      if (result === 'close') {
        pull.set(withSpring(bounds.get().frame.height, { ...BACK, velocity: speed * 1000 }))
        close(true)
      } else if (result === 'none') comeBack()
      else {
        const next = at.get() + (result === 'next' ? 1 : -1)
        turn(next, speed)
        scheduleOnRN(onTurn, next)
      }
    } else if (now.kind !== 'nothing') {
      const settled = settleZoom(zoom.get(), bounds.get())
      if (left.length === 0 || settled.scale === 1) ease(settled)
      else rest.set(settled)
    }

    if (left.length > 0 && rest.get().scale > 1) hold(left)
    else doing.set({ kind: 'nothing' })
    if (left.length === 0) tapped(lifted)
  }

  /** The system took the fingers for itself: what they did so far is undone. */
  const cancelled = () => {
    'worklet'
    const now = doing.get()
    tap.set(null)
    lastTap.set(null)
    if (now.kind === 'drag') comeBack()
    else if (now.kind !== 'nothing') ease(settleZoom(zoom.get(), bounds.get()))
    doing.set({ kind: 'nothing' })
  }

  const gesture = useManualGesture({
    testID: 'photo',
    onTouchesDown: ({ allTouches }) => {
      'worklet'
      down(allTouches)
    },
    onTouchesMove: ({ allTouches }) => {
      'worklet'
      move(allTouches)
    },
    onTouchesUp: ({ allTouches, changedTouches }) => {
      'worklet'
      for (const lifted of changedTouches) {
        up(
          lifted,
          // Android counts the finger that lifts among all of them.
          allTouches.filter(({ id }) => !changedTouches.some((each) => each.id === id)),
        )
      }
    },
    onTouchesCancel: () => {
      'worklet'
      cancelled()
    },
  })

  // The frame changed its size (words came or went under it), or the photo said its own.
  const { width, height } = frame
  useEffect(() => {
    const next: Bounds = { frame: { width, height }, picture: { width: picture.width, height: picture.height } }
    scheduleOnUI(() => {
      'worklet'
      const moved = next.frame.width !== bounds.get().frame.width
      bounds.set(next)
      if (moved) strip.set(placeOf(at.get()))
      if (rest.get().scale === 1 || doing.get().kind !== 'nothing') return
      const settled = settleZoom(rest.get(), next)
      rest.set(settled)
      zoom.set(settled)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, picture.width, picture.height])

  return {
    gesture,
    strip,
    pull,
    zoom,
    turnTo(next) {
      scheduleOnUI(() => {
        'worklet'
        turn(next)
      })
      onTurn(next)
    },
  }
}
