import { Trans, useTranslation } from 'react-i18next'
import { Link, Outlet } from 'react-router'
import { Icon, type IconName } from '../components/Icon'
import { LanguageSelect } from '../components/LanguageSelect'
import { Logo } from '../components/Logo'
import { RULES_PATH, useInstance } from '../lib/instance'
import styles from './AuthLayout.module.css'

/** Signed-out pages: slim header, the form, and a word about this server. */
export function AuthLayout() {
  const { t } = useTranslation()
  const server = useInstance()

  const points: { icon: IconName; key: 'chrono' | 'federated' | 'private' }[] = [
    { icon: 'clock', key: 'chrono' },
    { icon: 'globe', key: 'federated' },
    { icon: 'shield', key: 'private' },
  ]

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Logo />
          <LanguageSelect className={styles.lang} />
        </div>
      </header>

      <div className={styles.body}>
        <div className={styles.form}>
          <Outlet />
        </div>

        <aside className={styles.intro} aria-labelledby="auth-intro-title">
          <h2 id="auth-intro-title" className={styles.tagline}>
            {t('auth.intro.tagline')}
          </h2>
          <ul className={styles.points}>
            {points.map((p) => (
              <li key={p.key}>
                <span className={styles.pointIcon}>
                  <Icon name={p.icon} size={20} />
                </span>
                <span>
                  <b>{t(`auth.intro.${p.key}.title`)}</b>
                  <br />
                  {t(`auth.intro.${p.key}.text`)}
                </span>
              </li>
            ))}
          </ul>

          <div className={styles.server}>
            <span className={styles.serverHost}>{server.host}</span>
            {server.description && <p className={styles.serverText}>{server.description}</p>}
            <p className={styles.serverMeta}>
              <Trans i18nKey="auth.intro.people" count={server.userCount} components={{ b: <b /> }} />
              {server.rules.length > 0 && (
                <>
                  {' · '}
                  <Link to={RULES_PATH}>{t('auth.serverRules')}</Link>
                </>
              )}
            </p>
          </div>
        </aside>
      </div>

      <footer className={styles.footer}>
        <a href="https://pletyvo.social">{t('auth.footer.about')}</a>
        <a href="https://docs.pletyvo.social">{t('auth.footer.docs')}</a>
        <a href="https://github.com/pletyvo-social/pletyvo">{t('auth.footer.source')}</a>
      </footer>
    </div>
  )
}
