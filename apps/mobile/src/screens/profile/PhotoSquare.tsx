import type { Image as Media } from '@pletyvo/types'
import { Image } from 'expo-image'
import type { Ref } from 'react'
import { type GestureResponderEvent, Pressable, type PressableInstance, StyleSheet, useWindowDimensions } from 'react-native'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'

/** Between photos in a grid. */
export const BETWEEN = 4

/** How many stand side by side: more on a phone that lies on its side, as in a wide window of the web app. */
export const usePhotoColumns = (stands: number, lies: number) => (useWindowDimensions().width < 600 ? stands : lies)

type Props = {
  image: Media
  label: string
  onPress: (event: GestureResponderEvent) => void
  ref?: Ref<PressableInstance>
}

/** A photo among others, cut to a square, which opens it. */
export function PhotoSquare({ image, label, onPress, ref }: Props) {
  const styles = useStyles()
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.square, pressed && pressedStyle]}
    >
      <Image
        testID="picture"
        source={{ uri: image.smallUrl }}
        placeholder={image.blurhash ? { blurhash: image.blurhash } : undefined}
        contentFit="cover"
        recyclingKey={image.id}
        style={StyleSheet.absoluteFill}
      />
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  square: { aspectRatio: 1, overflow: 'hidden', borderRadius: 4, borderCurve: 'continuous', backgroundColor: color['surface-muted'] },
}))
