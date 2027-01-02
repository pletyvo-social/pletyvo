import { ACCENT_TOKEN } from '@pletyvo/core/myProfile'
import type { Accent, CoverPattern } from '@pletyvo/types'
import { Image } from 'expo-image'
import { useMemo } from 'react'
import { StyleSheet, View } from 'react-native'
import { Path, Svg } from 'react-native-svg'
import { useTheme } from '../../theme/ThemeProvider'
import { COLUMN } from '../../ui/sides'

type Props = {
  accent: Accent
  pattern: CoverPattern
  /** The address of a photo: it takes the place of the pattern. */
  photo?: string
  /** In points. */
  height: number
}

/** The top of a person's page: their photo, or a colour of the scheme with a pattern on it. */
export function Cover({ accent, pattern, photo, height }: Props) {
  const { colors } = useTheme().theme
  const lines = useMemo(() => (pattern === 'none' ? null : { weave, stripes }[pattern](COLUMN, height)), [pattern, height])
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ height, overflow: 'hidden', backgroundColor: colors[ACCENT_TOKEN[accent]] }}
    >
      {photo ? (
        <Image testID="cover" source={{ uri: photo }} contentFit="cover" style={StyleSheet.absoluteFill} />
      ) : (
        lines && (
          <Svg testID={pattern} width={COLUMN} height={height} opacity={0.3}>
            <Path d={lines} fill={pattern === 'stripes' ? colors.surface : 'none'} stroke={pattern === 'weave' ? colors.surface : 'none'} strokeWidth={2} />
          </Svg>
        )
      )}
    </View>
  )
}

/*
 * The web app's patterns (ProfilePage.module.css), each drawn as one shape over
 * the widest cover there is: as tiles, an iPhone cuts slanted stripes apart.
 */

const WAVE = { wide: 40, high: 20 }
/** Across the stripes: every 18 points one of 6. Along the edge of the cover, which they meet at half a right angle, that is longer. */
const STRIPE = { every: 18 * Math.SQRT2, wide: 6 * Math.SQRT2 }

const count = (length: number, each: number) => Array.from({ length: Math.ceil(length / each) }, (_, n) => n * each)

const weave = (width: number, height: number) =>
  count(height, WAVE.high)
    .map((top) => `M0 ${top + 10}${'c10 0 10-8 20-8s10 8 20 8'.repeat(Math.ceil(width / WAVE.wide))}`)
    .join('')

const stripes = (width: number, height: number) =>
  count(width + height, STRIPE.every)
    .map((left) => `M${left} 0h${STRIPE.wide}l${-height} ${height}h${-STRIPE.wide}z`)
    .join('')
