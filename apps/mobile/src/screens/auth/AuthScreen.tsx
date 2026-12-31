import { InstanceContext } from '@pletyvo/core/instance'
import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { open } from '../../shell/open'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { LoadState } from '../../ui/LoadState'
import { Notice } from '../../ui/Notice'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { useServer } from './ServerProvider'
import { ServerRow } from './ServerRow'

type Props = {
  /** For a page whose bar doesn't say it. */
  title?: string
  said: Parameters<typeof ServerRow>[0]['said']
  /** The form, once the server has answered. */
  children: ReactNode
  /** Under the form. */
  below?: ReactNode
}

/** A page for signing in or up: whose server it is, and then what that server allows. */
export function AuthScreen({ title, said, children, below }: Props) {
  const styles = useStyles()
  const { address, answer } = useServer()
  return (
    <Screen>
      <Card style={styles.card}>
        {title && (
          <Text size="big" weight="bold" accessibilityRole="header">
            {title}
          </Text>
        )}
        <ServerRow said={said} />
        {answer.at === 'ready' ? (
          // What was typed for one server isn't for another.
          <InstanceContext key={address} value={answer.info}>
            {children}
          </InstanceContext>
        ) : (
          <NoForm />
        )}
      </Card>
      {answer.at === 'ready' && <InstanceContext value={answer.info}>{below}</InstanceContext>}
    </Screen>
  )
}

/** In place of the form, while the server hasn't answered or when it can't be used. */
function NoForm() {
  const { t } = useTranslation()
  const styles = useStyles()
  const { host, answer, retry } = useServer()
  if (answer.at !== 'failed') return <LoadState failed={false} onRetry={retry} />
  const again = { does: retry, says: t('app.retry') }
  const elsewhere = { does: () => open('/server'), says: t('phone.server.other') }
  // Only a server that didn't answer may do so the next time.
  const [first, second] = answer.why === 'unreachable' ? [again, elsewhere] : [elsewhere, again]
  return (
    <View style={styles.failed}>
      <Notice error>{t(`phone.server.errors.${answer.why}`, { host })}</Notice>
      <Button onPress={first.does}>{first.says}</Button>
      <Button variant="secondary" onPress={second.does}>
        {second.says}
      </Button>
    </View>
  )
}

const useStyles = themed(() => ({
  card: { gap: space[4], paddingVertical: space[5] },
  failed: { gap: space[3] },
}))
