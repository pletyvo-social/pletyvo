import { Pressable, View } from 'react-native'
import { radius, space, TOUCH } from '../theme/sizes'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { Text } from './Text'

type Props<T extends string> = {
  /** What they choose, for a screen reader. */
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}

/** One of a few, as pills in a row: which part of a list is shown. */
export function FilterTabs<T extends string>({ label, value, options, onChange }: Props<T>) {
  const styles = useStyles()
  return (
    <View accessibilityLabel={label} style={styles.group}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            style={({ pressed }) => [styles.pill, selected && styles.selected, pressed && pressedStyle]}
            onPress={() => onChange(option.value)}
          >
            <Text size="small" weight="strong">
              {option.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const useStyles = themed((color) => ({
  group: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  pill: {
    minHeight: TOUCH,
    paddingHorizontal: 14,
    paddingVertical: space[2],
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
  },
  selected: { borderColor: color.selected, backgroundColor: color.selected },
}))
