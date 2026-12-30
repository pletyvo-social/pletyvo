import { ApiError, errorText, resendSignupCode, signIn } from '@pletyvo/api-client/api'
import { clearPendingSignup, digitsOnly, signupErrorAction, type PendingSignup } from '@pletyvo/api-client/pendingSignup'
import { useEffect, useState, type FormEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Captcha } from '../components/Captcha'
import { Card } from '../components/Card'
import { TextField } from '../components/TextField'
import { useCaptcha } from '../lib/useCaptcha'
import styles from './AuthPage.module.css'

type Props = {
  pending: PendingSignup
  /** hCaptcha's site key when the server turns it on: every resend runs it. */
  captchaSiteKey: string | null
  /** Back to the form: with a message, or with the field someone took first. */
  onBack: (message?: string, field?: 'email' | 'username') => void
  /** A new code went out: the sign-up as the server now has it. */
  onPending: (pending: PendingSignup) => void
  onSignedIn: () => void
}

/** Seconds until `at` (epoch ms, this device's clock), at least 0. */
const secondsUntil = (at: number, now: number) => Math.max(0, Math.ceil((at - now) / 1000))

/**
 * The second step of a sign-up on a server that confirms email addresses:
 * the 6-digit code the email gave. Phones and mail apps can fill it in
 * (`one-time-code`); a pasted code keeps only its digits.
 */
export function SignupCodeStep({ pending, captchaSiteKey, onBack, onPending, onSignedIn }: Props) {
  const { t } = useTranslation()
  const captcha = useCaptcha()
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string>()
  const [message, setMessage] = useState<{ text: string; error: boolean }>()
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const wait = secondsUntil(pending.resendAt, now)

  // Ticks while the resend button waits, then stops.
  useEffect(() => {
    if (wait === 0) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [wait])

  function showError(error: unknown) {
    if (!(error instanceof ApiError)) return setMessage({ text: t('app.errors.unexpected'), error: true })
    const action = signupErrorAction(error.code)
    switch (action.kind) {
      case 'code':
        return setCodeError(error.message)
      case 'step':
        return setMessage({ text: errorText(error), error: true })
      case 'back':
        clearPendingSignup()
        return onBack(error.message)
      case 'field':
        clearPendingSignup()
        return onBack(undefined, action.field)
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setMessage(undefined)
    if (code.length !== 6) return setCodeError(t('auth.errors.codeLength'))
    setCodeError(undefined)
    setBusy(true)
    try {
      await signIn('/auth/register/verify', { signupId: pending.signupId, code })
      clearPendingSignup()
      onSignedIn()
    } catch (error) {
      setBusy(false)
      showError(error)
    }
  }

  async function onResend() {
    setMessage(undefined)
    setCodeError(undefined)
    setBusy(true)
    try {
      let captchaToken: string | undefined
      if (captchaSiteKey) {
        try {
          captchaToken = await captcha.execute()
        } catch {
          // Closed without solving it: nothing was sent.
          return setMessage({ text: t('auth.errors.captchaRequired'), error: true })
        }
      }
      const next = await resendSignupCode({ signupId: pending.signupId, captchaToken })
      setCode('')
      setNow(Date.now())
      onPending(next)
      setMessage({ text: t('auth.code.resent'), error: false })
    } catch (error) {
      showError(error)
    } finally {
      // The server has seen this token: the next resend needs a fresh one.
      if (captchaSiteKey) captcha.reset()
      setBusy(false)
    }
  }

  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.code.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.code.sentTo" values={{ email: pending.email }} components={{ b: <b /> }} />
        </p>
      </div>

      <form className={styles.form} onSubmit={(e) => void onSubmit(e)} noValidate>
        {message && (
          <p className={message.error ? styles.formError : styles.note} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </p>
        )}
        <TextField
          label={t('auth.code.label')}
          name="one-time-code"
          autoComplete="one-time-code"
          inputMode="numeric"
          autoFocus
          spellCheck={false}
          className={styles.code}
          value={code}
          onChange={(e) => {
            setCode(digitsOnly(e.target.value))
            setCodeError(undefined)
          }}
          hint={t('auth.code.hint')}
          required
          error={codeError}
        />
        <Button type="submit" className={styles.submit} disabled={busy}>
          {t('auth.code.submit')}
        </Button>
        <Button variant="secondary" className={styles.submit} disabled={busy || wait > 0} onClick={() => void onResend()}>
          {wait > 0 ? t('auth.code.resendIn', { seconds: wait }) : t('auth.code.resend')}
        </Button>
        {captchaSiteKey && <Captcha ref={captcha.ref} siteKey={captchaSiteKey} invisible onToken={() => {}} />}
      </form>

      <hr className={styles.divider} />
      <p className={styles.switch}>
        <button
          type="button"
          className={styles.linkButton}
          // While a check or a resend is out: its answer would bring the step back.
          disabled={busy}
          onClick={() => {
            clearPendingSignup()
            onBack()
          }}
        >
          {t('auth.code.back')}
        </button>
      </p>
    </Card>
  )
}
