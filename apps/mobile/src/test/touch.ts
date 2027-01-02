import { act, fireEvent, type within } from '@testing-library/react-native'
import { createGestureController, getByGestureTestId } from 'react-native-gesture-handler/jest-utils'

/* Fingers on a part of the app that follows them itself, in the clock of Jest. */

/** What the native side says of each touch; the library keeps the names to itself. */
const [DOWN, MOVE, UP, CANCEL] = [1, 2, 3, 4]

/** Points from the upper left corner of what they are on. */
export type Point = readonly [x: number, y: number]
type Touch = { id: number; x: number; y: number; absoluteX: number; absoluteY: number }
type Followed = { handlerTag: number; detectorCallbacks: { jsEventHandler: (event: object) => void } }

const toTouch = ([x, y]: Point, id: number): Touch => ({ id, x, y, absoluteX: x, absoluteY: y })

/** The fingers of a hand on the gesture with this test id. */
export function hand(name: string) {
  const down = new Map<number, Touch>()

  const say = (eventType: number, changedTouches: Touch[]) =>
    act(async () => {
      const gesture = getByGestureTestId(name) as unknown as Followed
      gesture.detectorCallbacks.jsEventHandler({
        ...{ handlerTag: gesture.handlerTag, eventType, state: 2, pointerType: 0 },
        ...{ allTouches: [...down.values()], numberOfTouches: down.size, changedTouches },
      })
    })
  /** Time goes by. */
  const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms))

  const fingers = {
    wait,
    /** Puts down one finger more. */
    async down(at: Point, id = down.size) {
      const touch = toTouch(at, id)
      down.set(id, touch)
      await say(DOWN, [touch])
    },
    /** Moves the fingers to these places, the first one first. */
    async move(...to: Point[]) {
      const touches = [...down.keys()].slice(0, to.length).map((id, n) => toTouch(to[n], id))
      for (const touch of touches) down.set(touch.id, touch)
      await say(MOVE, touches)
    },
    /** Lifts a finger, maybe somewhere else than where it moved last. */
    async up(id = 0, at?: Point) {
      const touch = at ? toTouch(at, id) : down.get(id)!
      down.delete(id)
      await say(UP, [touch])
    },
    /** The system takes the touch for itself. */
    async cancel() {
      const touches = [...down.values()]
      down.clear()
      await say(CANCEL, touches)
    },
    async tap(at: Point) {
      await fingers.down(at)
      await wait(50)
      await fingers.up()
    },
    /** Drags one finger from one place to another in this many milliseconds, and leaves it there. */
    async drag(from: Point, to: Point, ms = 600) {
      await fingers.down(from)
      for (const part of [0.25, 0.5, 0.75, 1]) {
        await wait(ms / 4)
        await fingers.move([from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part])
      }
    },
    /** The same, lifted at its end. Slow by default: only how far it went counts. */
    async swipe(from: Point, to: Point, ms = 600) {
      await fingers.drag(from, to, ms)
      await fingers.up()
    },
  }
  return fingers
}

type Found = Pick<ReturnType<typeof within>, 'getByTestId' | 'getAllByTestId'>
type Size = {
  /** Of all the parts together. */
  width: number
  /** Of each. */
  height: number
}

/**
 * A finger on the parts that one puts into order by dragging (`ui/Sortable`).
 * They are laid out first, since here nothing has a size by itself.
 */
export async function sorter(on: Found, { width, height }: Size) {
  const layout = (part: ReturnType<Found['getByTestId']>, size: object) => fireEvent(part, 'layout', { nativeEvent: { layout: size } })
  await layout(on.getByTestId('sortable'), { width })
  for (const cell of on.getAllByTestId('cell')) await layout(cell, { height })

  const finger = createGestureController('sortable')
  let from: Point = [0, 0]
  let at: Point = from
  const say = (what: 'activate' | 'update' | 'end' | 'cancel') =>
    act(async () => {
      const [x, y] = at
      if (what === 'activate') finger.begin({ x, y })
      finger[what]({ x, y, absoluteX: x, absoluteY: y + 200, translationX: x - from[0], translationY: y - from[1] })
      // Until the thread that draws has told the app.
      jest.advanceTimersByTime(20)
    })
  const settle = () => act(async () => jest.advanceTimersByTime(400))
  const fingers = {
    /** Holds what is here until it comes along. */
    async hold(where: Point) {
      from = at = where
      await say('activate')
    },
    async drag(to: Point) {
      at = to
      await say('update')
    },
    async drop() {
      await say('end')
      await settle()
    },
    /** The system takes the touch for itself. */
    async lose() {
      await say('cancel')
      await settle()
    },
    /** Takes what is here to there. */
    async move(where: Point, to: Point) {
      await fingers.hold(where)
      await fingers.drag(to)
      await fingers.drop()
    },
  }
  return fingers
}
