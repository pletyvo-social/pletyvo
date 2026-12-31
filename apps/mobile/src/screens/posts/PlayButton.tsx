import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'

type Props = {
  /** Which of the post's videos it plays: "Play video 1 of 2". */
  name: string
  /** What is said of the video. */
  about?: string
  onPress: () => void
  children?: ReactNode
}

/** The button over the whole picture of a video that stands still. */
export function PlayButton({ name, about, onPress, children }: Props) {
  const styles = useStyles()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityHint={about} onPress={onPress} style={styles.button}>
      {({ pressed }) => (
        <>
          <View style={[styles.sign, pressed && pressedStyle]}>
            <Icon name="play" size={30} color="on-primary" filled most={1} />
          </View>
          {children}
        </>
      )}
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  button: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  sign: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 32,
    backgroundColor: color.primary,
    boxShadow: '0 2px 12px rgba(0, 0, 0, 0.35)',
  },
}))
