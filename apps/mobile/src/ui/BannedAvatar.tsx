import { Circle, ClipPath, Defs, Ellipse, G, Path, Svg } from 'react-native-svg'
import { useTheme } from '../theme/ThemeProvider'

/** The ball of yarn of the web app's BannedAvatar.tsx, which has no file to share: parts.test.tsx compares the two. */
export const lines = {
  thread: 'M69 71C76 77 72 85 79 87C84 88 87 84 84 81',
  strands: [
    'M22 44A26 26 0 0 1 46 25',
    'M27 42A21 21 0 0 1 44 30',
    'M32 40A16 16 0 0 1 42 35',
    'M74 58A26 26 0 0 1 56 76',
    'M69 58A21 21 0 0 1 55 71',
  ],
  eyes: 'M33.7 47.7L42.3 56.3M42.3 47.7L33.7 56.3M53.7 47.7L62.3 56.3M62.3 47.7L53.7 56.3',
}

/** The picture of a banned person, in place of their avatar. */
export function BannedAvatar() {
  const { colors } = useTheme().theme
  return (
    <Svg testID="banned" viewBox="0 0 100 100" width="100%" height="100%">
      <Defs>
        <ClipPath id="yarn">
          <Circle cx="48" cy="51" r="29" />
        </ClipPath>
      </Defs>
      <Path d={lines.thread} stroke={colors.yarn} strokeWidth="3" fill="none" strokeLinecap="round" />
      <Circle cx="48" cy="51" r="29" fill={colors.yarn} />
      <G clipPath="url(#yarn)" stroke={colors['text-muted']} strokeWidth="2.4" fill="none" opacity="0.5" strokeLinecap="round">
        {lines.strands.map((d) => (
          <Path key={d} d={d} />
        ))}
      </G>
      <Path d={lines.eyes} stroke={colors['yarn-eyes']} strokeWidth="3.6" strokeLinecap="round" />
      <Ellipse cx="48" cy="66" rx="3.4" ry="2.8" fill={colors['yarn-mouth']} />
    </Svg>
  )
}
