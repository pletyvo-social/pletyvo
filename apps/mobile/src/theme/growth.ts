import { useWindowDimensions } from 'react-native'

const MOST = 1.75

/**
 * How many times larger icons and marks are than usual: they grow with the
 * text that is set in the phone, though at its largest sizes the words need
 * the room more.
 */
export const useGrowth = () => Math.min(Math.max(useWindowDimensions().fontScale, 1), MOST)

/**
 * Text so large that what stands beside it would break its words: that goes
 * below them. Only iPhones have such sizes, the two largest.
 */
export const useStacked = () => useWindowDimensions().fontScale > 2.5
