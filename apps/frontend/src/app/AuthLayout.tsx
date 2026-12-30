import { ApiError } from '@pletyvo/api-client/api'
import { InstanceContext, loadInstance, RULES_PATH, useInstance, type InstanceInfo } from '@pletyvo/core/instance'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Outlet, useLocation } from 'react-router'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { Icon, type IconName } from '../components/Icon'
import { LanguageSelect } from '../components/LanguageSelect'
import { Logo } from '../components/Logo'
import { RulesLink } from '../components/RulesLink'
import { OfferAcceptContext } from '../lib/rulesAcceptance'
import pageStyles from '../pages/AuthPage.module.css'
import styles from './AuthLayout.module.css'

/** Signed-out pages: slim header, the form, and a word about this server. */
export function AuthLayout() {
  const { t } = useTranslation()

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Logo />
          <LanguageSelect className={styles.lang} />
        </div>
      </header>

      <InstanceGate>
        <AuthBody />
      </InstanceGate>

      <footer className={styles.footer}>
        <a href="https://pletyvo.social">{t('auth.footer.about')}</a>
        <a href="https://docs.pletyvo.social">{t('auth.footer.docs')}</a>
        <a href="https://github.com/pletyvo-social/pletyvo">{t('auth.footer.source')}</a>
      </footer>
    </div>
  )
}

const POINTS: { icon: IconName; key: 'chrono' | 'federated' | 'private' }[] = [
  { icon: 'clock', key: 'chrono' },
  { icon: 'globe', key: 'federated' },
  { icon: 'shield', key: 'private' },
]

/** The form, and a word about this server. */
function AuthBody() {
  const { t } = useTranslation()
  const server = useInstance()
  // The sign-up form's way to accept the rules, while it asks to.
  const [accept, setAccept] = useState<(() => void) | null>(null)
  const offerAccept = useCallback((next: (() => void) | null) => setAccept(() => next), [])
  // Not beside the rules themselves.
  const linksRules = useLocation().pathname !== RULES_PATH && server.rules.length > 0
  const hasMeta = server.userCount !== undefined || linksRules

  return (
    <div className={styles.body}>
      <div className={styles.form}>
        <OfferAcceptContext value={offerAccept}>
          <Outlet />
        </OfferAcceptContext>
      </div>

      <aside className={styles.intro} aria-labelledby="auth-intro-title">
        <h2 id="auth-intro-title" className={styles.tagline}>
          {t('auth.intro.tagline')}
        </h2>
        <ul className={styles.points}>
          {POINTS.map((p) => (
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
          {hasMeta && (
            <p className={styles.serverMeta}>
              {server.userCount !== undefined && (
                <Trans i18nKey="auth.intro.people" count={server.userCount} components={{ b: <b /> }} />
              )}
              {server.userCount !== undefined && linksRules && ' · '}
              {linksRules && (
                <RulesLink server={server} onAccept={accept ?? undefined}>
                  {t('auth.serverRules')}
                </RulesLink>
              )}
            </p>
          )}
        </div>
      </aside>
    </div>
  )
}

type GateState = { status: 'loading' } | { status: 'ready'; info: InstanceInfo } | { status: 'failed'; message: string }

/**
 * In development `?registration=closed` (or `open`) overrides the server's
 * answer, so both states of the sign-up page can be checked without
 * restarting the backend.
 */
function asAsked(info: InstanceInfo, search: string): InstanceInfo {
  const flag = import.meta.env.DEV ? new URLSearchParams(search).get('registration') : null
  return flag === 'closed' || flag === 'open' ? { ...info, registrationOpen: flag === 'open' } : info
}

/** Loads `GET /api/v1/instance` for the pages under it, and says so when it can't. */
function InstanceGate({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const { search } = useLocation()
  const [state, setState] = useState<GateState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    loadInstance().then(
      (info) => {
        if (live) setState({ status: 'ready', info })
      },
      (error: unknown) => {
        if (live) setState({ status: 'failed', message: error instanceof ApiError ? error.message : i18n.t('app.errors.unexpected') })
      },
    )
    return () => {
      live = false
    }
  }, [attempt, i18n])

  if (state.status === 'ready') return <InstanceContext value={asAsked(state.info, search)}>{children}</InstanceContext>

  return (
    <div className={styles.body}>
      <div className={styles.form}>
        <Card as="main" className={pageStyles.card} aria-busy={state.status === 'loading'}>
          {state.status === 'loading' ? (
            <p className={pageStyles.note} role="status">
              {t('auth.loading')}
            </p>
          ) : (
            <>
              <div className={pageStyles.heading}>
                <h1 className={pageStyles.title}>{t('auth.unavailable.title')}</h1>
                <p>{state.message}</p>
              </div>
              <Button
                className={pageStyles.submit}
                onClick={() => {
                  setState({ status: 'loading' })
                  setAttempt((n) => n + 1)
                }}
              >
                {t('auth.unavailable.retry')}
              </Button>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
