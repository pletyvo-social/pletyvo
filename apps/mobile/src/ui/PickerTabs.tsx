import type { ReactNode } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { radius, space, TOUCH } from '../theme/sizes'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'

/** The groups of emoji or the packs of stickers, above their grid. Those that don't fit are a swipe away. */
export function PickerTabs({ label, children }: { label: string; children: ReactNode }) {
  const styles = useStyles()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={label}
      style={styles.tabs}
    >
      {children}
    </ScrollView>
  )
}

type Props = {
  /** For a screen reader: the others see a picture of what is in it. */
  name: string
  selected: boolean
  onPress: () => void
  children: ReactNode
}

export function PickerTab({ name, selected, onPress, children }: Props) {
  const styles = useStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.tab, selected && styles.selected, pressed && pressedStyle]}
      onPress={onPress}
    >
      <View style={!selected && styles.dim}>{children}</View>
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  // It takes its own height: beside a grid in a column it would stretch.
  tabs: { flexGrow: 0, borderBottomWidth: 1, borderColor: color.border, paddingBottom: space[1] },
  tab: {
    minWidth: TOUCH,
    minHeight: TOUCH,
    paddingHorizontal: space[1],
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderCurve: 'continuous',
  },
  selected: { backgroundColor: color.selected },
  dim: { opacity: 0.6 },
}))
