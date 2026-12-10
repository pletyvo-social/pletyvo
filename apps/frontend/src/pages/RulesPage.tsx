import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Card } from '../components/Card'
import { useInstance } from '../lib/instance'
import styles from './AuthPage.module.css'

/** The admin's rules for this server, readable before signing up. */
export function RulesPage() {
  const { t } = useTranslation()
  const server = useInstance()
  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.rules.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.rules.subtitle" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>
      {server.rules.length > 0 ? (
        <ol className={styles.rules}>
          {server.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ol>
      ) : (
        <p className={styles.note}>{t('auth.rules.empty')}</p>
      )}
      <hr className={styles.divider} />
      <p className={styles.switch}>
        <Link to="/register">{t('auth.rules.back')}</Link>
      </p>
    </Card>
  )
}
