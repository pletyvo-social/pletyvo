import { View } from 'react-native'
import { useGrowth } from '../../theme/growth'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Text } from '../../ui/Text'

/** The rules of a server, numbered, as its administrators wrote them. */
export function RulesList({ rules }: { rules: string[] }) {
  const styles = useStyles()
  const width = 24 * useGrowth()
  return (
    <View style={styles.list}>
      {rules.map((rule, index) => (
        <View key={index} accessible style={styles.rule}>
          <Text tone="muted" style={[styles.number, { minWidth: width }]}>{`${index + 1}.`}</Text>
          <Text selectable style={styles.words}>
            {rule}
          </Text>
        </View>
      ))}
    </View>
  )
}

const useStyles = themed(() => ({
  list: { gap: space[3] },
  rule: { flexDirection: 'row', gap: space[2] },
  number: { fontVariant: ['tabular-nums'] },
  words: { flex: 1 },
}))
