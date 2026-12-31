import type { Language } from '@pletyvo/i18n'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import {
  AccessibilityInfo,
  type Insets,
  type RefreshControlProps,
  ScrollView,
  StyleSheet,
  TextInput,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import i18n from '../i18n'
import { ThemeProvider } from '../theme/ThemeProvider'

/** What the app has around each of its parts. */
export const Around = ({ children }: { children: ReactNode }) => (
  <GestureHandlerRootView>
    <ThemeProvider>{children}</ThemeProvider>
  </GestureHandlerRootView>
)

/** Puts a part of the app on the screen, in its colours and in one of its languages. */
export async function show(part: ReactElement, language: Language = 'en') {
  await i18n.changeLanguage(language)
  return render(part, { wrapper: Around })
}

/** The first part on the screen, or in this one, that was given this. */
function partWith(prop: string, inside = screen.root) {
  const parts = inside ? [inside, ...inside.queryAll(() => true)] : []
  return parts.find((part) => part.props[prop])
}

/** The circle at the top of a page that can be pulled down: whether it turns, and what a pull calls. */
export function pullCircle(inside = screen.root): RefreshControlProps {
  const page = partWith('refreshControl', inside)
  if (!page) throw new Error('No page here can be pulled down')
  return page.props.refreshControl.props
}

/** The room that a page leaves at its left and its right side. */
export function sides(): [left: number, right: number] {
  const { paddingLeft = 0, paddingRight = 0 } = StyleSheet.flatten(partWith('contentContainerStyle')?.props.contentContainerStyle) ?? {}
  return [paddingLeft, paddingRight]
}

/** The room under the last thing on a page. */
export function end(): number {
  return Number((StyleSheet.flatten(partWith('contentContainerStyle')?.props.contentContainerStyle) ?? {}).paddingBottom ?? 0)
}

/** Rests a finger on something that can be pressed, for this long in ms, and takes it off. */
export async function hold(part: Parameters<typeof fireEvent>[0], ms = 600) {
  const touch = { persist: () => undefined, nativeEvent: { pageX: 0, pageY: 0, touches: [], changedTouches: [] } }
  await fireEvent(part, 'responderGrant', { ...touch, dispatchConfig: { registrationName: 'onResponderGrant' } })
  await act(async () => jest.advanceTimersByTime(ms))
  await fireEvent(part, 'responderRelease', { ...touch, dispatchConfig: { registrationName: 'onResponderRelease' } })
}

/** Scrolls the list on the screen, or in this part of it, to here with a finger, and lets it come to rest. */
export async function scrollList(y: number, inside = screen.root) {
  const list = partWith('onScroll', inside)
  if (!list) throw new Error('No list is here')
  await fireEvent.scroll(list, {
    nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 400, height: 4000 }, layoutMeasurement: { width: 400, height: 900 } },
  })
  await act(async () => jest.advanceTimersByTime(300))
}

/**
 * How far the list has moved its page by itself, to keep what is in view there:
 * it does so with a part of no height, a million points down. Null without it.
 */
export function heldBy(): number | null {
  const tops = screen.root?.queryAll(() => true).map((part) => StyleSheet.flatten(part.props.style)?.top) ?? []
  const top = tops.find((each) => each >= 999_000)
  return top === undefined ? null : top - 1_000_000
}

/** Where the app itself has scrolled its pages to since it was asked last. */
export function scrolledTo(): number[] {
  const { calls } = jest.mocked<(to: { y: number }) => void>(ScrollView.prototype.scrollTo).mock
  return calls.splice(0).map(([to]) => to.y)
}

/** Until the phone has drawn its next picture. */
export async function nextFrame() {
  const drawn = jest.fn()
  requestAnimationFrame(drawn)
  await waitFor(() => expect(drawn).toHaveBeenCalled())
}

/** The names of the fields into which the app itself has put the cursor since it was asked last. One that has just come gets it two frames later. */
export async function cursorsPut(): Promise<string[]> {
  await nextFrame()
  await nextFrame()
  const { contexts } = jest.mocked<() => void>(TextInput.prototype.focus).mock
  return (contexts.splice(0) as unknown as { props: TextInputProps }[]).map(({ props }) => props.accessibilityLabel ?? '')
}

/** The names of the parts from which the app has told a screen reader to go on. */
export function readerLed(): string[] {
  const { calls } = jest.mocked(AccessibilityInfo.sendAccessibilityEvent).mock
  return calls.map(([part]) => {
    const { accessibilityLabel, children } = (part as unknown as { props: TextProps }).props
    return accessibilityLabel ?? wordsIn(children)
  })
}

/** For `waitFor`: longer than the app leaves a screen reader to find its own place. */
export const PATIENTLY = { timeout: 3_000 }

/** Waits until a screen reader has been led to the part of this name. */
export const readerAt = (name: string) => waitFor(() => expect(readerLed().at(-1)).toBe(name), PATIENTLY)

/** What the app has told a screen reader to say, beside the parts of the page. */
export const readerTold = (): string[] =>
  jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mock.calls.map(([words]) => words)

const wordsIn = (part: ReactNode): string =>
  Children.toArray(part)
    .map((each) => (isValidElement<{ children?: ReactNode }>(each) ? wordsIn(each.props.children) : String(each)))
    .join('')

/** How much room this part leaves a finger, wide and high: its own box, and how far beyond it a touch still counts. */
export function fingerRoom({ props }: ReturnType<typeof screen.getByRole>): [wide: number, high: number] {
  const { minWidth, minHeight } = StyleSheet.flatten<ViewStyle>(props.style) ?? {}
  const { left = 0, right = 0, top = 0, bottom = 0 }: Insets = props.hitSlop ?? {}
  return [Number(minWidth ?? 0) + left + right, Number(minHeight ?? 0) + top + bottom]
}
