import type { Language } from '@pletyvo/i18n'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import type { ReactElement, ReactNode } from 'react'
import { type RefreshControlProps, ScrollView, StyleSheet } from 'react-native'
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

/** Scrolls the list on the screen to here with a finger, and lets it come to rest. */
export async function scrollList(y: number) {
  const list = partWith('contentContainerStyle')
  if (!list) throw new Error('No list is here')
  await fireEvent.scroll(list, {
    nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 400, height: 4000 }, layoutMeasurement: { width: 400, height: 900 } },
  })
  await act(async () => jest.advanceTimersByTime(300))
}

/** How far the list has moved its page by itself, to keep what is in view there: it does so with a part of no height, a million points down. */
export function heldBy(): number {
  const tops = screen.root?.queryAll(() => true).map((part) => StyleSheet.flatten(part.props.style)?.top) ?? []
  return (tops.find((top) => top >= 999_000) ?? 1_000_000) - 1_000_000
}

/** Where the app itself has scrolled its pages to since it was asked last. */
export function scrolledTo(): number[] {
  const { calls } = jest.mocked<(to: { y: number }) => void>(ScrollView.prototype.scrollTo).mock
  return calls.splice(0).map(([to]) => to.y)
}
