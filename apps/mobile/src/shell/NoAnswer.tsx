import { clearSession } from '@pletyvo/api-client/session'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { signIn } from '../device/session'
import { currentServer } from '../device/settings'
import { themed } from '../theme/themed'
import { ask } from '../ui/ask'
import { Button } from '../ui/Button'
import { LoadState } from '../ui/LoadState'
import { useSplashOver } from './splash'

/** While the app finds out who is here. The splash covers it at first. */
export function Starting() {
  const styles = useStyles()
  return (
    <View testID="starting" style={styles.page}>
      <LoadState failed={false} onRetry={() => undefined} />
    </View>
  )
}

/**
 * Someone is signed in, and their server doesn't answer. It may never again,
 * so there is a way out that doesn't need it.
 */
export function NoAnswer({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { bottom } = useSafeAreaInsets()
  useSplashOver()

  async function leave() {
    const { host } = new URL(currentServer())
    const sure = await ask({ title: t('phone.leave.title'), body: t('phone.leave.body', { host }), confirm: t('header.signOut') })
    if (!sure) return
    // Not signOut(): that would wait for the server, and the next sign-in for that.
    await signIn.write(null)
    clearSession('signedOut')
  }

  return (
    <View style={[styles.page, { paddingBottom: bottom }]}>
      <LoadState failed message={message} onRetry={onRetry} />
      <Button variant="quiet" onPress={() => void leave()}>
        {t('phone.leave.button')}
      </Button>
    </View>
  )
}

const useStyles = themed((color) => ({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg },
}))
