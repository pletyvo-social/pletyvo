import { type IconName, icons } from '@pletyvo/core/icons'
import type { ThemeToken } from '@pletyvo/core/themes'
import { Circle, Path, Rect, Svg } from 'react-native-svg'
import { useGrowth } from '../theme/growth'
import { useTheme } from '../theme/ThemeProvider'

export type { IconName }

type Props = {
  name: IconName
  size?: number
  color?: ThemeToken
  /** A colour that is none of the scheme's: over a photo. */
  ink?: string
  filled?: boolean
  /** How many times larger it may grow with the text, where its place stays as it is. */
  most?: number
}

/** The web app's icons, as lines in a colour of the scheme, growing with the text. Decoration: what they stand for is said beside them. */
export function Icon({ name, size = 22, color = 'text', ink, filled = false, most = Infinity }: Props) {
  const { colors } = useTheme().theme
  const line = ink ?? colors[color]
  const side = size * Math.min(useGrowth(), most)
  return (
    <Svg
      width={side}
      height={side}
      viewBox="0 0 24 24"
      fill={filled ? line : 'none'}
      stroke={line}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {icons[name].map((shape, index) => {
        if ('d' in shape) return <Path key={index} {...shape} />
        return 'r' in shape ? <Circle key={index} {...shape} /> : <Rect key={index} {...shape} />
      })}
    </Svg>
  )
}
