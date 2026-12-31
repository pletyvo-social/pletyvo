import { act } from '@testing-library/react-native'
import { getByGestureTestId } from 'react-native-gesture-handler/jest-utils'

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
