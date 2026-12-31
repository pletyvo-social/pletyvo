import { ApiError, errorText, resendSignupCode, signIn } from '@pletyvo/api-client/api'
import { clearPendingSignup, digitsOnly, type PendingSignup, signupErrorAction } from '@pletyvo/api-client/pendingSignup'
import { useInstance } from '@pletyvo/core/instance'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useSession } from '../../shell/Session'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { useServer } from './ServerProvider'
import { useCaptcha } from './useCaptcha'

type Props = {
  pending: PendingSignup
  /** Back to the form: with a message, or with the field someone took first. */
  onBack: (message?: string, field?: 'email' | 'username') => void
  /** A new code went out: the sign-up as the server now has it. */
  onPending: (pending: PendingSignup) => void
}

/** Seconds until `at` (epoch ms, this phone's clock), at least 0. */
const secondsUntil = (at: number, now: number) => Math.max(0, Math.ceil((at - now) / 1000))

/** The second step of a sign-up on a server that confirms email addresses: the six digits from the email. */
export function CodeStep({ pending, onBack, onPending }: Props) {
  const { t } = useTranslation()
  const server = useInstance()
  const { entered } = useSession()
  const { busy, during } = useServer()
  const captcha = useCaptcha(server.captcha?.siteKey)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string>()
  const [message, setMessage] = useState<{ text: string; error: boolean }>()
  const [now, setNow] = useState(() => Date.now())
  const wait = secondsUntil(pending.resendAt, now)

  // Ticks while the button waits, then stops.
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

  async function confirm() {
    if (busy) return
    setMessage(undefined)
    if (code.length !== 6) return setCodeError(t('auth.errors.codeLength'))
    setCodeError(undefined)
    await during(async () => {
      try {
        await signIn('/auth/register/verify', { signupId: pending.signupId, code })
        clearPendingSignup()
        entered()
      } catch (error) {
        showError(error)
      }
    })
  }

  async function resend() {
    setMessage(undefined)
    setCodeError(undefined)
    await during(async () => {
      const captchaToken = server.captcha ? await captcha.ask() : undefined
      // Closed without solving it: nothing was sent.
      if (captchaToken === null) return setMessage({ text: t('auth.errors.captchaRequired'), error: true })
      try {
        const next = await resendSignupCode({ signupId: pending.signupId, captchaToken })
        setCode('')
        setNow(Date.now())
        onPending(next)
        setMessage({ text: t('auth.code.resent'), error: false })
      } catch (error) {
        showError(error)
      }
    })
  }

  return (
    <>
      <Text>
        <Trans i18nKey="auth.code.sentTo" values={{ email: pending.email }} components={{ b: <Text weight="strong" /> }} />
      </Text>
      {message && <Notice error={message.error}>{message.text}</Notice>}
      <TextField
        label={t('auth.code.label')}
        hint={t('auth.code.hint')}
        value={code}
        onChangeText={(typed) => {
          setCode(digitsOnly(typed))
          setCodeError(undefined)
        }}
        error={codeError}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        autoFocus
      />
      <Button busy={busy} onPress={() => void confirm()}>
        {t('auth.code.submit')}
      </Button>
      <Button variant="secondary" disabled={busy || wait > 0} onPress={() => void resend()}>
        {wait > 0 ? t('auth.code.resendIn', { seconds: wait }) : t('auth.code.resend')}
      </Button>
      <Button
        variant="quiet"
        // While a check or a new code is on its way: its answer would bring this step back.
        disabled={busy}
        onPress={() => {
          clearPendingSignup()
          onBack()
        }}
      >
        {t('auth.code.back')}
      </Button>
      {captcha.view}
    </>
  )
}
