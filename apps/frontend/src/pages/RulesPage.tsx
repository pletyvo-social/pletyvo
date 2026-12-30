import { useInstance } from '@pletyvo/core/instance'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useSignedIn } from '../app/useSignedIn'
import { Card } from '../components/Card'
import { RulesList } from '../components/RulesList'
import styles from './AuthPage.module.css'

/** The administrators' rules for this server, readable before signing up. */
export function RulesPage() {
  const { t } = useTranslation()
  const server = useInstance()
  const signedIn = useSignedIn()
  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.rules.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.rules.subtitle" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>
      {server.rules.length > 0 ? (
        <RulesList rules={server.rules} />
      ) : (
        <p className={styles.note}>{t('auth.rules.empty')}</p>
      )}
      <hr className={styles.divider} />
      <p className={styles.switch}>
        {signedIn === 'in' && <Link to="/feed">{t('auth.rules.backToFeed')}</Link>}
        {signedIn === 'out' && <Link to="/register">{t('auth.rules.back')}</Link>}
        {/* Holds the line while that is found out. */}
        {signedIn === 'checking' && '\u00a0'}
      </p>
    </Card>
  )
}
