import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { useLow } from '../theme/growth'
import { radius, space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { pressedStyle } from './Button'
import { Icon } from './Icon'
import { spoken } from './spoken'
import { Text } from './Text'

type Props = {
  children: string
  chosen: boolean
  /** One of its row, or, as a box to tick, any of them. */
  role?: 'radio' | 'checkbox'
  onPress: () => void
}

/** A short choice, side by side with others in `Chips`. */
export function Chip({ children, chosen, role = 'radio', onPress }: Props) {
  const styles = useStyles()
  const { minHeight, hitSlop } = useLow(36)
  return (
    <Pressable
      {...spoken(role, { checked: chosen })}
      accessibilityLabel={children}
      onPress={onPress}
      hitSlop={hitSlop}
      style={({ pressed }) => [styles.chip, { minHeight }, chosen && styles.chosen, pressed && pressedStyle]}
    >
      {role === 'checkbox' && chosen && <Icon name="check" size={16} color="link" />}
      <Text size="small" weight={chosen ? 'strong' : 'regular'}>
        {children}
      </Text>
    </Pressable>
  )
}

export function Chips({ children }: { children: ReactNode }) {
  const styles = useStyles()
  return <View style={styles.row}>{children}</View>
}

const useStyles = themed((color) => ({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1],
    paddingHorizontal: 14,
    paddingVertical: space[1],
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color['field-border'],
    backgroundColor: color.surface,
  },
  chosen: { borderColor: color.link, backgroundColor: color.active },
}))
