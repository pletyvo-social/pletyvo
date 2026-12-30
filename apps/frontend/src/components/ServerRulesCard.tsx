import { useLoadedInstance } from '@pletyvo/core/instance'
import { Trans, useTranslation } from 'react-i18next'
import page from '../pages/Page.module.css'
import { Card, CardTitle } from './Card'
import { RulesLink } from './RulesLink'

/** The server's rules in Settings, for people who have joined. Nothing while none are published. */
export function ServerRulesCard() {
  const { t } = useTranslation()
  const server = useLoadedInstance()
  if (!server?.rules.length) return null
  return (
    <Card>
      <CardTitle>{t('feed.yourServer')}</CardTitle>
      <p className={page.mutedText}>
        <Trans i18nKey="feed.yourServerHost" values={{ host: server.host }} components={{ b: <b /> }} />{' '}
        <RulesLink server={server}>{t('auth.serverRules')}</RulesLink>
      </p>
    </Card>
  )
}
