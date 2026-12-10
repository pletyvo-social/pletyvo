import { useState, type FormEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { TextField } from '../components/TextField'
import { useInstance } from '../lib/instance'
import styles from './AuthPage.module.css'

/** Mirrors the backend's loginSchema: email + password. */
export function LoginPage() {
  const { t } = useTranslation()
  const server = useInstance()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({})
  const [busy, setBusy] = useState(false)

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const next = {
      email: email.trim() ? undefined : t('auth.errors.emailRequired'),
      password: password ? undefined : t('auth.errors.passwordRequired'),
    }
    setErrors(next)
    if (next.email || next.password) return
    // TODO: POST /api/v1/auth/login; INVALID_CREDENTIALS → t('auth.errors.invalidCredentials').
    setBusy(true)
    void navigate('/feed')
  }

  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.login.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.login.subtitle" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>

      <form className={styles.form} onSubmit={onSubmit} noValidate>
        <TextField
          label={t('auth.fields.email')}
          type="email"
          name="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
        />
        <TextField
          label={t('auth.fields.password')}
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
        />
        <Button type="submit" className={styles.submit} disabled={busy}>
          {t('auth.login.submit')}
        </Button>
      </form>

      <p className={styles.note}>{t('auth.login.otherServer')}</p>

      <hr className={styles.divider} />
      <p className={styles.switch}>
        {t('auth.login.noAccount')} <Link to="/register">{t('auth.login.toRegister')}</Link>
      </p>
    </Card>
  )
}
