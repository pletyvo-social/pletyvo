import { useId, useState, type FormEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from '../components/Button'
import { buttonClassName } from '../components/buttonClassName'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { TextField } from '../components/TextField'
import { RULES_PATH, useInstance } from '../lib/instance'
import type { InstanceInfo } from '../mocks/data'
import styles from './AuthPage.module.css'

/** Same rule as the backend's localNameSchema. */
const USERNAME = /^[a-z0-9_]{3,30}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD = 8

/** Where to look for another server when this one is closed. */
const SERVERS_URL = 'https://pletyvo.social'

export function RegisterPage() {
  const server = useInstance()
  return server.registrationOpen ? <RegisterForm server={server} /> : <RegistrationClosed server={server} />
}

type Field = 'username' | 'email' | 'password' | 'rules'
/** Keys under auth.errors, translated at render time so they follow the language. */
type Errors = Partial<Record<Field, 'username' | 'email' | 'passwordShort' | 'rules'>>

function RegisterForm({ server }: { server: InstanceInfo }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [rules, setRules] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const rulesErrorId = useId()
  const errorText = (field: Field) => {
    const key = errors[field]
    return key && t(`auth.errors.${key}`, { min: MIN_PASSWORD })
  }

  function validate(): Errors {
    return {
      username: USERNAME.test(username) ? undefined : 'username',
      email: EMAIL.test(email.trim()) ? undefined : 'email',
      password: password.length >= MIN_PASSWORD ? undefined : 'passwordShort',
      rules: rules ? undefined : 'rules',
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const next = validate()
    setErrors(next)
    if (Object.values(next).some(Boolean)) return
    // TODO: POST /api/v1/auth/register { email, password, username, locale: i18n.resolvedLanguage }.
    // EMAIL_TAKEN / NAME_TAKEN → t('auth.errors.emailTaken' | 'auth.errors.nameTaken').
    setBusy(true)
    void navigate('/feed')
  }

  const address = `@${username || t('auth.register.addressPlaceholder')}@${server.host}`

  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.register.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.register.subtitle" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>

      <form className={styles.form} onSubmit={onSubmit} noValidate>
        <TextField
          label={t('auth.fields.username')}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={30}
          suffix={`@${server.host}`}
          value={username}
          onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
          hint={
            <>
              {t('auth.register.usernameHint')}
              <br />
              {t('auth.register.address')} <span className={styles.address}>{address}</span>
            </>
          }
          required
          error={errorText('username')}
        />
        <TextField
          label={t('auth.fields.email')}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          hint={t('auth.register.emailHint')}
          required
          error={errorText('email')}
        />
        <TextField
          label={t('auth.fields.password')}
          type="password"
          name="new-password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={t('auth.register.passwordHint', { min: MIN_PASSWORD })}
          required
          error={errorText('password')}
        />

        <div>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={rules}
              onChange={(e) => setRules(e.target.checked)}
              required
              aria-invalid={errors.rules ? true : undefined}
              aria-describedby={errors.rules ? rulesErrorId : undefined}
            />
            <span>
              {server.rules.length > 0 ? (
                <Trans i18nKey="auth.register.acceptRules" components={{ a: <a href={RULES_PATH} target="_blank" rel="noreferrer" /> }} />
              ) : (
                t('auth.register.acceptRulesPlain')
              )}
            </span>
          </label>
          {errors.rules && (
            <p id={rulesErrorId} className={styles.checkError} role="alert">
              {errorText('rules')}
            </p>
          )}
        </div>

        <Button type="submit" className={styles.submit} disabled={busy}>
          {t('auth.register.submit')}
        </Button>
      </form>

      <hr className={styles.divider} />
      <p className={styles.switch}>
        {t('auth.register.haveAccount')} <Link to="/login">{t('auth.register.toLogin')}</Link>
      </p>
    </Card>
  )
}

/** Shown instead of the form when the server's admin has closed sign-ups. */
function RegistrationClosed({ server }: { server: InstanceInfo }) {
  const { t } = useTranslation()
  return (
    <Card as="main" className={styles.card}>
      <span className={styles.closedIcon}>
        <Icon name="lock" size={26} />
      </span>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.closed.title')}</h1>
        <p>
          <Trans i18nKey="auth.closed.text" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>

      {server.registrationClosedMessage && (
        <figure className={styles.adminNote}>
          <figcaption>{t('auth.closed.adminNote')}</figcaption>
          <blockquote>{server.registrationClosedMessage}</blockquote>
        </figure>
      )}

      <ul className={styles.options}>
        <li className={styles.option}>
          <b>{t('auth.closed.otherServerTitle')}</b>
          <span className={styles.note}>{t('auth.closed.otherServerText', { host: server.host })}</span>
          <a href={SERVERS_URL} className={buttonClassName('primary', 'md', styles.submit)}>
            {t('auth.closed.findServer')}
          </a>
        </li>
      </ul>

      <hr className={styles.divider} />
      <p className={styles.switch}>
        {t('auth.register.haveAccount')} <Link to="/login">{t('auth.register.toLogin')}</Link>
      </p>
    </Card>
  )
}
