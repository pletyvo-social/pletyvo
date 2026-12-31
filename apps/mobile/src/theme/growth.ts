import { useWindowDimensions } from 'react-native'

const MOST = 1.75

/**
 * How many times larger icons and marks are than usual: they grow with the
 * text that is set in the phone, though at its largest sizes the words need
 * the room more.
 */
export const useGrowth = () => Math.min(Math.max(useWindowDimensions().fontScale, 1), MOST)

/** The system's own bars keep their height whatever the text size is: how much the words in them may grow. */
export const IN_BAR = 1.25

/** Buttons and headings grow less than what one reads, or their long words would break in the middle. */
export const IN_BUTTON = 2.5
export const inHeading = { heading: 2.6, big: 2.2 } as const

/**
 * Text so large that what stands beside it would break its words: that goes
 * below them. Only iPhones have such sizes, the two largest.
 */
export const useStacked = () => useWindowDimensions().fontScale > 2.5
