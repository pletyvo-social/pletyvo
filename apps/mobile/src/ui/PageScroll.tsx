import {
  createContext,
  forwardRef,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type HostInstance, type ScrollViewProps, StyleSheet, useWindowDimensions, type ViewInstance } from 'react-native'
import {
  KeyboardAwareScrollView,
  type KeyboardAwareScrollViewRef,
  KeyboardController,
  KeyboardEvents,
} from 'react-native-keyboard-controller'
import { useReducedMotion } from 'react-native-reanimated'
import { useGrowth } from '../theme/growth'
import { space } from '../theme/sizes'
import { readerIsOn } from './reader'
import { useCovered } from './sides'

/** A field one writes in has a row of buttons under it: that stays above the keyboard too. All such room is for text of the usual size. */
const ROW = 110
/** The line one writes, which is in view whatever else is not. */
const LINE = 36

type Where = 'nearest' | 'middle'
type Page = {
  reveal: (part: HostInstance | null, where?: Where, glide?: boolean) => void
  keepRoom: (points: number) => void
  /** What scrolls. */
  scroller: RefObject<KeyboardAwareScrollViewRef | null>
  /** Tells between which lines of the window the page is in view: under its header, above the system's bars and the keyboard. */
  inView: (then: (first: number, last: number) => void) => void
}

const Page = createContext<Page>({
  reveal: () => undefined,
  keepRoom: () => undefined,
  scroller: { current: null },
  inView: () => undefined,
})

/** The page that a part is on. */
export const usePage = () => use(Page)

/** Scrolls the page so that a part of it is in view: as little as that takes, or until it is in the middle. It glides there, unless told not to. */
export const useReveal = () => use(Page).reveal

/**
 * For a field with more under it than a row of buttons: how much of that stays
 * in view above the keyboard. Call it with true as one begins to write, and
 * with false as one stops. It is for a field that brings the keyboard up: if
 * the room changed while one goes there from another field, the page would
 * scroll twice as far as it should.
 */
export function useRoomBelow(points: number): (writing: boolean) => void {
  const { keepRoom } = use(Page)
  // It may go, and the cursor with it.
  useEffect(() => () => keepRoom(ROW), [keepRoom])
  return (writing) => keepRoom(writing ? points : ROW)
}

/** How long a busy phone may take to draw what comes into a part, and how long the page goes along with it from then on, in ms. */
const COMES = 3000
const FOLLOW = 600

/**
 * For a part that grows: the page shows it whole once there is more in it,
 * by a `count` of what it holds, and for a moment after `follow()`, which may
 * be told `then` what to do once the page has gone along. The part itself gets
 * `inView`; `show()` brings it there now.
 */
export function useInView(count: number) {
  const reveal = useReveal()
  const part = useRef<ViewInstance>(null)
  const until = useRef(0)
  const before = useRef(count)
  const after = useRef<() => void>(undefined)
  const follow = useCallback((then?: () => void) => {
    until.current = Date.now() + COMES
    after.current = then
  }, [])
  useLayoutEffect(() => {
    if (count > before.current) follow()
    before.current = count
  }, [count, follow])
  return {
    follow,
    show: () => reveal(part.current),
    inView: {
      ref: part,
      onLayout() {
        if (Date.now() >= until.current) return
        until.current = Math.min(until.current, Date.now() + FOLLOW)
        reveal(part.current)
        after.current?.()
        after.current = undefined
      },
    },
  }
}

type Props = ScrollViewProps & { children?: ReactNode }

/**
 * What scrolls on a page, with what one writes in above the keyboard, and its
 * end clear of the system's bars. A list has it as its `renderScrollComponent`.
 */
export const PageScroll = forwardRef<KeyboardAwareScrollViewRef, Props>(function PageScroll(
  { children, contentContainerStyle, onScroll, ...rest },
  ref,
) {
  const scroll = useRef<KeyboardAwareScrollViewRef>(null)
  useImperativeHandle(ref, () => scroll.current as KeyboardAwareScrollViewRef)
  const offset = useRef(0)
  const [room, keepRoom] = useState(ROW)
  const growth = useGrowth()
  const { height } = useWindowDimensions()
  const covered = useCovered()
  const { paddingBottom = 0 } = StyleSheet.flatten(contentContainerStyle) ?? {}
  const still = useReducedMotion()

  // A phone on its side leaves little between its header and the keyboard: not room for all that a field has under it.
  const [most, setMost] = useState(Infinity)
  useEffect(() => {
    const opening = KeyboardEvents.addListener('keyboardWillShow', (keyboard) =>
      scroll.current?.measureInWindow((_x, top) => setMost(height - keyboard.height - top - LINE * growth)),
    )
    return () => opening.remove()
  }, [height, growth])

  const page = useMemo<Page>(() => {
    const inView: Page['inView'] = (then) =>
      scroll.current?.measureInWindow((_x, top, _width, tall) =>
        then(top + space[3], Math.min(top + tall - covered, height - KeyboardController.state().height) - space[3]),
      )
    return {
      keepRoom,
      scroller: scroll,
      inView,
      reveal(part, where = 'nearest', glide = true) {
        inView((first, last) => {
          part?.measureInWindow((_partX, y, _partWidth, partTall) => {
            const below = y + partTall - last
            let by = 0
            if (where === 'middle') by = y + partTall / 2 - (first + last) / 2
            else if (y < first) by = y - first
            else if (below > 0) by = Math.min(below, y - first)
            // A screen reader that loses its place goes on from what is in view: from something on the way, were the page to glide.
            const animated = glide && !still && !readerIsOn()
            if (by !== 0) scroll.current?.scrollTo({ y: Math.max(0, offset.current + by), animated })
          })
        })
      },
    }
  }, [height, covered, still])

  return (
    <KeyboardAwareScrollView
      ref={scroll}
      {...rest}
      // The room is the page's own: of what an iPhone adds for its bars, nothing knows that scrolls the page by itself,
      // and its end would stop behind them, as when the keyboard closes.
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={[contentContainerStyle, { paddingBottom: Number(paddingBottom) + covered }]}
      bottomOffset={Math.max(0, Math.min(room * growth, most))}
      // It stays where one has got to, as in the phone's own apps.
      disableScrollOnKeyboardHide
      onScroll={(event) => {
        offset.current = event.nativeEvent.contentOffset.y
        onScroll?.(event)
      }}
    >
      <Page value={page}>{children}</Page>
    </KeyboardAwareScrollView>
  )
})
