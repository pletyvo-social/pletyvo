import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type ScrollView, View } from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, {
  LinearTransition,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { radius } from '../theme/sizes'
import { themed } from '../theme/themed'
import { besideOthers } from './Grid'
import { usePage } from './PageScroll'
import { pace, partAt, placeFor, type Slots, type Spot, spotOf } from './slots'

/** How long one holds a part before it comes along, in ms: before that, the finger scrolls the page. */
const HOLD = 300
/** The others give way, and the one that was held goes to its place, in this many ms. */
const GLIDES = 180
/** A held part goes this far beyond the others: enough to feel where they end. */
const BEYOND = 12

const gliding = LinearTransition.duration(GLIDES)

type Props<T> = {
  items: T[]
  keyOf: (item: T) => string
  /** More than one: the parts have to be of the same height then. */
  columns?: number
  gap: number
  /** Draws a part. The one that is `held` is drawn once more, under the finger: no screen reader goes there, and it needs no ref. */
  draw: (item: T, at: number, held: boolean) => ReactElement
  /** A part was put to another place. */
  onMove: (from: number, to: number) => void
  /** Stands after them, and stays there. */
  last?: ReactElement | false
  disabled?: boolean
}

/** The order while one moves a part. It stays until the items come in it, or in another one. */
type Move = { of: string; order: string[]; from: number; key: string | null; wide: number }
/** What the thread that draws knows of the part that is held. */
type Hand = { start: Spot; own: number; others: number[]; slots: Slots; end: Spot; at: number }

/**
 * Parts that one puts into another order: one holds a part, and drags it to
 * its place. A finger that moves at once scrolls the page, as anywhere. Not
 * everyone can drag, so there has to be another way to do the same.
 */
export function Sortable<T>({ items, keyOf, columns = 1, gap, draw, onMove, last, disabled = false }: Props<T>) {
  const styles = useStyles()
  const page = usePage()
  const keys = items.map(keyOf)
  const of = keys.join(' ')
  const [move, setMove] = useState<Move | null>(null)
  // The items have come in an order of their own.
  if (move && move.of !== of) setMove(null)
  const shown = move?.of === of ? move : null
  const order = shown?.order ?? keys

  /** The same for what happens between two times it is drawn. */
  const now = useRef<Move | null>(null)
  const show = (next: Move | null) => {
    now.current = next
    setMove(next)
  }
  const width = useRef(0)
  const heights = useRef(new Map<string, number>())
  const heightsOf = (some: string[]) => some.map((key) => heights.current.get(key) ?? 0)

  const hand = useSharedValue<Hand | null>(null)
  /** Where the held part is drawn. */
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  /** How far the finger has gone, and where it is in the window. */
  const gone = useSharedValue<Spot>({ x: 0, y: 0 })
  const finger = useSharedValue(0)
  /** What is in view of the page, in the window. */
  const view = useSharedValue({ first: 0, last: Infinity })

  const scroller = useAnimatedRef<ScrollView>()
  // Before the next line's own, which looks for it.
  useEffect(() => void scroller(page.scroller.current), [page, scroller])
  const scrolled = useScrollOffset(scroller)
  const began = useSharedValue(0)

  // What the thread that draws calls stays the same; what it does is of the last time this was drawn.
  const does = useRef<{ lift: (at: Spot) => void; goTo: (at: number) => void; drop: (lost: boolean) => void; rest: () => void }>(undefined)
  const [{ lifted, over, dropped, there }] = useState(() => ({
    lifted: (at: Spot) => does.current?.lift(at),
    over: (at: number) => does.current?.goTo(at),
    dropped: (lost: boolean) => does.current?.drop(lost),
    there: () => does.current?.rest(),
  }))

  /** The held part goes with the finger, and with the page. */
  const follow = () => {
    'worklet'
    const held = hand.get()
    if (!held) return
    const { start, own, others, slots, end } = held
    const wide = slots.columns > 1 ? (slots.columns - 1) * ((slots.width + slots.gap) / slots.columns) + BEYOND : 0
    const toX = slots.columns > 1 ? Math.min(Math.max(start.x + gone.get().x, -BEYOND), wide) : 0
    const toY = Math.min(Math.max(start.y + gone.get().y + scrolled.get() - began.get(), -BEYOND), end.y + BEYOND)
    x.set(toX)
    y.set(toY)
    const at = placeFor({ x: toX, y: toY }, others, own, slots)
    if (at === held.at) return
    hand.set({ ...held, at })
    scheduleOnRN(over, at)
  }

  const going = useFrameCallback(({ timeSincePreviousFrame }) => {
    'worklet'
    const { first, last: lastLine } = view.get()
    const by = hand.get() ? pace(finger.get(), first, lastLine) * (timeSincePreviousFrame ?? 0) : 0
    if (by !== 0) scrollTo(scroller, 0, Math.max(scrolled.get() + by, 0), false)
  }, false)
  useAnimatedReaction(
    () => scrolled.get(),
    () => follow(),
  )

  function lift(at: Spot) {
    const slots = { columns, gap, width: width.current }
    const sizes = heightsOf(keys)
    const from = partAt(at, sizes, slots)
    if (from === -1) return
    const start = spotOf(from, sizes, slots)
    const others = sizes.filter((_, other) => other !== from)
    const end = spotOf(keys.length - 1, [...others, sizes[from]], slots)
    x.set(start.x)
    y.set(start.y)
    hand.set({ start, own: sizes[from], others, slots, end, at: from })
    page.inView((first, lastLine) => view.set({ first, last: lastLine }))
    going.setActive(true)
    show({ of, order: keys, from, key: keys[from], wide: (slots.width + gap) / columns - gap })
  }

  function goTo(at: number) {
    const held = now.current
    if (!held?.key) return
    const others = held.order.filter((key) => key !== held.key)
    show({ ...held, order: others.toSpliced(at, 0, held.key) })
  }

  function drop(lost: boolean) {
    const held = now.current
    if (!held?.key) return
    going.setActive(false)
    hand.set(null)
    const { key } = held
    if (lost) show({ ...held, order: keys })
    const inOrder = lost ? keys : held.order
    const to = spotOf(inOrder.indexOf(key), heightsOf(inOrder), { columns, gap, width: width.current })
    x.set(withTiming(to.x, { duration: GLIDES }))
    y.set(
      withTiming(to.y, { duration: GLIDES }, () => {
        'worklet'
        scheduleOnRN(there)
      }),
    )
  }

  function rest() {
    const held = now.current
    if (!held?.key) return
    const to = held.order.indexOf(held.key)
    show(to === held.from ? null : { ...held, key: null })
    if (to !== held.from) onMove(held.from, to)
  }

  useLayoutEffect(() => {
    does.current = { lift, goTo, drop, rest }
  })
  // Another order, other parts, or none any more: what one holds is let go.
  useEffect(
    () => () => {
      now.current = null
      hand.set(null)
      going.setActive(false)
    },
    [of, hand, going],
  )

  const drag = usePanGesture({
    testID: 'sortable',
    enabled: !disabled && items.length > 1,
    activateAfterLongPress: HOLD,
    onActivate: (event) => {
      'worklet'
      began.set(scrolled.get())
      gone.set({ x: 0, y: 0 })
      finger.set(event.absoluteY)
      scheduleOnRN(lifted, { x: event.x, y: event.y })
    },
    onUpdate: (event) => {
      'worklet'
      gone.set({ x: event.translationX, y: event.translationY })
      finger.set(event.absoluteY)
      follow()
    },
    onFinalize: (event) => {
      'worklet'
      scheduleOnRN(dropped, event.canceled)
    },
  })

  const larger = columns > 1 ? 1.08 : 1.02
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }, { translateY: y.get() }, { scale: larger }] }))
  const byKey = new Map(items.map((item) => [keyOf(item), item]))
  const heldAt = shown?.key ? order.indexOf(shown.key) : -1
  return (
    <GestureDetector gesture={drag}>
      <View
        testID="sortable"
        collapsable={false}
        style={[styles.parts, { rowGap: gap }]}
        onLayout={(event) => {
          width.current = event.nativeEvent.layout.width
        }}
      >
        {order.map((key, at) => (
          <Animated.View
            key={key}
            testID="cell"
            layout={shown ? gliding : undefined}
            style={[cellOf(columns), besideOthers(at, columns, gap), key === shown?.key && styles.gone]}
            onLayout={(event) => void heights.current.set(key, event.nativeEvent.layout.height)}
          >
            {draw(byKey.get(key)!, at, false)}
          </Animated.View>
        ))}
        {last && (
          <Animated.View layout={shown ? gliding : undefined} style={[cellOf(columns), besideOthers(order.length, columns, gap)]}>
            {last}
          </Animated.View>
        )}
        {heldAt !== -1 && (
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.held, { width: shown?.wide }, place]}
          >
            {draw(byKey.get(order[heldAt])!, heldAt, true)}
          </Animated.View>
        )}
      </View>
    </GestureDetector>
  )
}

const cellOf = (columns: number) => ({ width: `${Math.floor(10_000 / columns) / 100}%` }) as const

const useStyles = themed((color) => ({
  parts: { flexDirection: 'row', flexWrap: 'wrap' },
  /** It keeps its place among the others: there it goes to. */
  gone: { opacity: 0 },
  held: {
    position: 'absolute',
    top: 0,
    left: 0,
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.surface,
    boxShadow: `0 6px 18px ${color.shadow}40`,
  },
}))
