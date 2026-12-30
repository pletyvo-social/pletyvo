import { useTranslation } from 'react-i18next'
import { ActivityIndicator, View } from 'react-native'
import { space } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { Button } from './Button'
import { LiveText, Text } from './Text'

/** A page's place while its data loads, or the way back when it couldn't. */
export function LoadState({ failed, message, onRetry }: { failed: boolean; message?: string; onRetry: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  return (
    <View style={styles.state}>
      {failed ? (
        <>
          <LiveText style={styles.text}>{message ?? t('app.errors.network')}</LiveText>
          <Button variant="secondary" onPress={onRetry}>
            {t('app.retry')}
          </Button>
        </>
      ) : (
        <>
          <ActivityIndicator color={colors['text-muted']} />
          <Text tone="muted">{t('app.loading')}</Text>
        </>
      )}
    </View>
  )
}

const useStyles = themed(() => ({
  state: { alignItems: 'center', gap: space[3], paddingVertical: space[6], paddingHorizontal: space[4] },
  text: { textAlign: 'center' },
}))
