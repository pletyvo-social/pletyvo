import type { AvatarColor } from '@pletyvo/core/views'
import { Image } from 'expo-image'
import { Text as NativeText, View } from 'react-native'
import { useTheme } from '../theme/ThemeProvider'
import { BannedAvatar } from './BannedAvatar'

type Props = {
  initial: string
  color: AvatarColor
  /** The picture's address; the letter shows until there is one. */
  src?: string
  /** In points. */
  size?: number
  shape?: 'round' | 'square'
  /** Of the surface it stands on, where it lies over something else: how wide, in points. */
  ring?: number
  /** A persona's: a dashed ring, so nobody takes it for a person's own avatar. */
  dashed?: boolean
  /** Banned on this server: the banned picture, whatever the picture or letter. */
  banned?: boolean
}

/** A picture, or a letter on a colour of the scheme. Decoration: the name stands beside it. */
export function Avatar({ initial, color, src, size = 44, shape = 'round', ring = 0, dashed = false, banned = false }: Props) {
  const { colors } = useTheme().theme
  const corner = shape === 'square' ? size * 0.22 : size / 2
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          borderRadius: corner,
          borderCurve: 'continuous',
          backgroundColor: colors[banned ? 'neutral' : color],
        },
        ring > 0 && { borderWidth: ring, borderColor: colors.surface },
        dashed && { outlineWidth: 2, outlineStyle: 'dashed', outlineColor: colors.link, outlineOffset: 2 },
      ]}
    >
      {banned ? (
        <BannedAvatar />
      ) : src ? (
        <Image testID="picture" source={{ uri: src }} style={{ width: '100%', height: '100%' }} contentFit="cover" recyclingKey={src} />
      ) : (
        // Its circle doesn't grow with the text size of the phone, so the letter doesn't either.
        <NativeText allowFontScaling={false} style={{ color: colors.text, fontSize: size * 0.38, fontWeight: '700' }}>
          {initial}
        </NativeText>
      )}
    </View>
  )
}
