import { errorText } from '@pletyvo/api-client/api'
import { type InstanceInfo, loadInstance } from '@pletyvo/core/instance'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Card } from '../../ui/Card'
import { LoadState } from '../../ui/LoadState'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { RulesList } from './RulesList'

type Read = { at: 'reading' } | { at: 'read'; info: InstanceInfo } | { at: 'failed'; message: string }

/** The administrators' rules of the app's server, for anyone, signed in or not. */
export function RulesPage() {
  const { t } = useTranslation()
  const [read, setRead] = useState<Read>({ at: 'reading' })

  const { at } = read
  useEffect(() => {
    if (at !== 'reading') return
    let live = true
    loadInstance().then(
      (info) => live && setRead({ at: 'read', info }),
      (error: unknown) => live && setRead({ at: 'failed', message: errorText(error) }),
    )
    return () => {
      live = false
    }
  }, [at])

  if (read.at !== 'read') {
    return (
      <Screen>
        <LoadState failed={read.at === 'failed'} message={read.at === 'failed' ? read.message : undefined} onRetry={() => setRead({ at: 'reading' })} />
      </Screen>
    )
  }
  const { host, rules } = read.info
  return (
    <Screen>
      <Card>
        <Text tone="muted">
          <Trans i18nKey="auth.rules.subtitle" values={{ host }} components={{ b: <Text weight="strong" tone="text" /> }} />
        </Text>
        {rules.length > 0 ? <RulesList rules={rules} /> : <Text>{t('auth.rules.empty')}</Text>}
      </Card>
    </Screen>
  )
}
