import { ApiError, signIn } from '@pletyvo/api-client/api'
import { useInstance } from '@pletyvo/core/instance'
import type { AccountBlock } from '@pletyvo/types'
import { useState, type FormEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '../components/Button'
import { Captcha } from '../components/Captcha'
import { Card } from '../components/Card'
import { TextField } from '../components/TextField'
import { offerInstall } from '../lib/installPrompt'
import { returnPath } from '../lib/returnTo'
import { useCaptcha } from '../lib/useCaptcha'
import styles from './AuthPage.module.css'

/** Mirrors the backend's loginSchema: email + password. */
export function LoginPage() {
  const { t, i18n } = useTranslation()
  const server = useInstance()
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const captcha = useCaptcha()
  const [errors, setErrors] = useState<{
    email?: 'emailRequired'
    password?: 'passwordRequired'
    captcha?: 'captchaRequired' | { server: string }
  }>({})
  const [formError, setFormError] = useState<'invalidCredentials' | { server: string }>()
  const [block, setBlock] = useState<AccountBlock>()
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const next = {
      email: email.trim() ? undefined : ('emailRequired' as const),
      password: password ? undefined : ('passwordRequired' as const),
      captcha: server.captcha && !captcha.token ? ('captchaRequired' as const) : undefined,
    }
    setErrors(next)
    setFormError(undefined)
    setBlock(undefined)
    if (next.email || next.password || next.captcha) return

    setBusy(true)
    try {
      await signIn('/auth/login', { email: email.trim(), password, captchaToken: captcha.token ?? undefined })
      // The app opens with the offer to install it, unless they've answered it before.
      offerInstall()
      void navigate(returnPath(location.state), { replace: true })
    } catch (error) {
      // The server has seen this token: it can't be used again.
      captcha.reset()
      setBusy(false)
      if (!(error instanceof ApiError)) setFormError({ server: t('app.errors.unexpected') })
      else if (error.code === 'INVALID_CREDENTIALS') setFormError('invalidCredentials')
      else if (error.code === 'CAPTCHA_FAILED') setErrors({ captcha: { server: error.message } })
      else if (error.code === 'ACCOUNT_BLOCKED' && error.block) setBlock(error.block)
      else setFormError({ server: error.message })
    }
  }

  const captchaError = errors.captcha && (typeof errors.captcha === 'string' ? t(`auth.errors.${errors.captcha}`) : errors.captcha.server)

  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.login.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.login.subtitle" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>

      <form className={styles.form} onSubmit={(e) => void onSubmit(e)} noValidate>
        {block && (
          <div className={styles.formError} role="alert">
            <p>
              {t('auth.blocked.title', {
                date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(block.until)),
              })}
            </p>
            <p>
              {t('auth.blocked.reason')} <span className={styles.blockReason}>{block.reason}</span>
            </p>
          </div>
        )}
        {formError && (
          <p className={styles.formError} role="alert">
            {typeof formError === 'string' ? t(`auth.errors.${formError}`) : formError.server}
          </p>
        )}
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
          required
          error={errors.email && t(`auth.errors.${errors.email}`)}
        />
        <TextField
          label={t('auth.fields.password')}
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          error={errors.password && t(`auth.errors.${errors.password}`)}
        />
        {server.captcha && (
          <Captcha ref={captcha.ref} siteKey={server.captcha.siteKey} onToken={(token) => {
              captcha.setToken(token)
              // Solved: the "confirm you're not a robot" message no longer applies.
              if (token) setErrors((current) => ({ ...current, captcha: undefined }))
            }} error={captchaError} />
        )}
        <Button type="submit" className={styles.submit} disabled={busy}>
          {t('auth.login.submit')}
        </Button>
      </form>

      <p className={styles.note}>{t('auth.login.otherServer')}</p>

      <hr className={styles.divider} />
      <p className={styles.switch}>
        {t('auth.login.noAccount')} <Link to="/register" state={location.state}>{t('auth.login.toRegister')}</Link>
      </p>
    </Card>
  )
}
