import { View } from 'react-native'
import { radius, space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { Icon } from './Icon'
import { LiveText } from './Text'

type Props = { title?: string; children: string; error?: boolean }

/** What came of something, above what it is about: what went wrong, or that it is done. */
export function Notice({ title, children, error = false }: Props) {
  const styles = useStyles()
  return (
    <View testID="notice" style={[styles.notice, error && styles.error]}>
      <Icon name={error ? 'alert' : 'check'} size={20} color={error ? 'like' : 'link'} />
      <View style={styles.words}>
        {title && (
          <LiveText weight="strong" selectable>
            {title}
          </LiveText>
        )}
        <LiveText selectable>{children}</LiveText>
      </View>
    </View>
  )
}

const useStyles = themed((color) => ({
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space[2],
    padding: space[3],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: color.active,
    backgroundColor: color.active,
  },
  error: { borderColor: color.like },
  words: { flex: 1, gap: space[1] },
}))
