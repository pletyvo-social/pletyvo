import { Platform, type TextStyle } from 'react-native'

/** The web app's spaces and corners (tokens.css), in points: sizes.test.ts compares them. */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24 } as const
export const radius = { sm: 8, md: 12, pill: 999 } as const

/** The least that a finger hits without aiming: Google asks for more than Apple. */
export const TOUCH = Platform.OS === 'android' ? 48 : 44

const text = (fontSize: number, lineHeight: number): TextStyle => ({ fontSize, lineHeight })

/**
 * The web app's text sizes, a point more where one reads: it has Inter, which
 * looks larger than the phones' own fonts at the same size. The phone
 * multiplies them by the text size that is set in it.
 */
export const textSizes = {
  tiny: text(12, 17),
  small: text(13, 18),
  body: text(15, 21),
  title: text(17, 23),
  heading: text(20, 26),
  big: text(24, 30),
} as const
