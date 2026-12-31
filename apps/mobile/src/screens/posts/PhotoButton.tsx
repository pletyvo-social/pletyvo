import type { Image } from '@pletyvo/types'
import type { ReactNode } from 'react'
import { Pressable, type StyleProp, View, type ViewStyle } from 'react-native'
import { pressedStyle } from '../../ui/Button'
import { type PhotoAbout, viewPhotos } from './viewing'

type Props = {
  /** The picture to open; without one, the children show as they are. */
  image: Image | null | undefined
  /** Names the button for screen readers: "Open the avatar". */
  label: string
  /** Whose picture it is, shown in the viewer. */
  about?: PhotoAbout
  children: ReactNode
  style?: StyleProp<ViewStyle>
}

/** Makes an avatar or a cover open on the whole screen. */
export function PhotoButton({ image, label, about, children, style }: Props) {
  if (!image) return <View style={style}>{children}</View>
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={({ currentTarget }) => viewPhotos({ photos: [image], index: 0, about, opener: currentTarget })}
      style={({ pressed }) => [style, pressed && pressedStyle]}
    >
      {children}
    </Pressable>
  )
}
