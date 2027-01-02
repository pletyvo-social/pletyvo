import type { ReactNode, Ref } from 'react'
import { type TextInstance, View, type ViewInstance, type ViewProps } from 'react-native'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { Text } from './Text'

/** From edge to edge, as the web app has it on a phone. */
export function Card({ padded = true, style, ...rest }: ViewProps & { padded?: boolean; ref?: Ref<ViewInstance> }) {
  const styles = useStyles()
  return <View style={[styles.card, padded && styles.padded, style]} {...rest} />
}

export function CardTitle({ children, count, ref }: { children: ReactNode; count?: number | string; ref?: Ref<TextInstance> }) {
  return (
    <Text ref={ref} size="title" weight="strong" accessibilityRole="header">
      {children}
      {count != null && (
        <Text weight="regular" tone="muted">
          {` · ${count}`}
        </Text>
      )}
    </Text>
  )
}

const useStyles = themed((color) => ({
  card: { backgroundColor: color.surface, borderColor: color.border, borderTopWidth: 1, borderBottomWidth: 1 },
  padded: { paddingVertical: 14, paddingHorizontal: space[4], gap: space[3] },
}))
