import { useWindowDimensions } from 'react-native'
import { space, TOUCH } from './sizes'

/** Icons and marks grow with the words beside them, though at the largest sizes the words need the room more. */
export const IN_MARK = 1.75

/** How many times larger icons and marks are than usual, by the text size that is set in the phone. */
export const useGrowth = () => Math.min(Math.max(useWindowDimensions().fontScale, 1), IN_MARK)

/**
 * A button that looks lower than a finger needs, by itself or in a line of
 * small ones, which is 32 points high as in the web app: its height, and how
 * far beyond it a touch still counts. That room must not be a part of its box.
 * Boxes that lie over each other are read in a wrong order by Android's screen
 * reader, and boxes side by side would push apart what belongs together.
 * Larger words make the button taller.
 */
export function useLow(looks = 32) {
  const minHeight = Math.min(looks * useGrowth(), TOUCH)
  const missing = TOUCH - minHeight
  const top = Math.min(missing, space[1])
  return { minHeight, hitSlop: { top, bottom: missing - top } }
}

/** How much of the room that a finger needs lies on each side of an icon. */
export const useBeside = (icon: number) => Math.max((TOUCH - icon * useGrowth()) / 2, 0)

/** The system's own bars keep their height whatever the text size is: how much the words in them may grow. */
export const IN_BAR = 1.25

/** Buttons and headings grow less than what one reads, or their long words would break in the middle. */
export const IN_BUTTON = 2.5
export const inHeading = { title: 2.2, heading: 2.6, big: 2.2 } as const

/**
 * Text so large that what stands beside it would break its words: that goes
 * below them. Only iPhones have such sizes, the two largest.
 */
export const useStacked = () => useWindowDimensions().fontScale > 2.5

/** How many parts with words stand side by side: fewer when the words are larger, so that none breaks in the middle. */
export const useColumns = (usual: number) => Math.max(Math.round(usual / useWindowDimensions().fontScale), 1)
