import { View } from 'react-native'
import { radius } from '../theme/sizes'
import { themed } from '../theme/themed'
import { Text } from './Text'

/** How many new ones there are. `label` says of what, for a screen reader. */
export function Badge({ count, label }: { count: number; label: string }) {
  const styles = useStyles()
  return (
    <View accessible accessibilityLabel={label} style={styles.badge}>
      <Text size="tiny" weight="strong" style={styles.count}>
        {count > 99 ? '99+' : count}
      </Text>
    </View>
  )
}

const useStyles = themed((color) => ({
  badge: {
    minWidth: 20,
    minHeight: 18,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: color.badge,
  },
  count: { fontVariant: ['tabular-nums'] },
}))
