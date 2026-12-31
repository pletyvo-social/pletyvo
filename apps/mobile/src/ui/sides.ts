import { createContext, use } from 'react'
import { Platform, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

/** The widest that a page's column gets: longer lines are hard to read. */
export const COLUMN = 640

/**
 * The room that a page leaves at its sides on a phone that lies on one: for
 * the camera and the round corners, and around its column. It goes inside
 * what scrolls, so that a thumb at the very edge scrolls too. A phone that
 * stands has none.
 */
export function useSides() {
  const { width } = useWindowDimensions()
  const { left, right } = useSafeAreaInsets()
  const around = (width - COLUMN) / 2
  return { paddingLeft: Math.max(left, around, 0), paddingRight: Math.max(right, around, 0) }
}

/** Whether a page is one of a tab's: the stack of each tab says so. */
export const InTab = createContext(false)

/**
 * How much of a page's end lies under the system's bars. An iPhone's tabs lie
 * over the page too, and the phone counts them in. Android's have a place of
 * their own under the page, and the system's bar is under them.
 */
export function useCovered(): number {
  const inTab = use(InTab)
  const { bottom } = useSafeAreaInsets()
  return Platform.OS === 'android' && inTab ? 0 : bottom
}
