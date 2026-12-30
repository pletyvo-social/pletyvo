import { register } from '@pletyvo/api-client/api'
import { loadPendingSignup, savePendingSignup, type PendingSignup } from '@pletyvo/api-client/pendingSignup'
import { useInstance, type InstanceInfo } from '@pletyvo/core/instance'
import { asUsername, checkSignup, errorAt, type FormError, type FormErrors, MIN_PASSWORD, signupRefusal } from '@pletyvo/core/signInForms'
import { languages, type Language } from '@pletyvo/i18n'
import { use, useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '../components/Button'
import { buttonClassName } from '../components/buttonClassName'
import { Captcha } from '../components/Captcha'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { RulesLink } from '../components/RulesLink'
import { TextField } from '../components/TextField'
import { offerInstall } from '../lib/installPrompt'
import { returnPath } from '../lib/returnTo'
import { OfferAcceptContext } from '../lib/rulesAcceptance'
import { useCaptcha } from '../lib/useCaptcha'
import styles from './AuthPage.module.css'
import { SignupCodeStep } from './SignupCodeStep'

/** Where to look for another server when this one is closed. */
const SERVERS_URL = 'https://pletyvo.social'

export function RegisterPage() {
  const server = useInstance()
  return server.registrationOpen ? <RegisterForm server={server} /> : <RegistrationClosed server={server} />
}

function RegisterForm({ server }: { server: InstanceInfo }) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const captcha = useCaptcha()
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [rules, setRules] = useState(false)
  const [errors, setErrors] = useState<FormErrors>({})
  const [formError, setFormError] = useState<FormError>()
  const [busy, setBusy] = useState(false)
  // On a server that confirms addresses: the sign-up waiting for its code.
  const [pending, setPending] = useState<PendingSignup | null>(loadPendingSignup)
  const rulesErrorId = useId()
  // Without rules there is nothing to accept.
  const asksRules = server.rules.length > 0

  const rulesBox = useRef<HTMLInputElement>(null)

  /** Accepts the rules where they were read, then goes on from the box, now ticked. */
  const acceptRules = useCallback(() => {
    setRules(true)
    setErrors((current) => ({ ...current, rules: undefined }))
    rulesBox.current?.focus()
  }, [])

  // The link beside the form offers the same, while the box is there and not ticked.
  const offerAccept = use(OfferAcceptContext)
  const mayAccept = asksRules && !rules && !pending
  useEffect(() => {
    if (!mayAccept) return
    offerAccept(acceptRules)
    return () => offerAccept(null)
  }, [mayAccept, acceptRules, offerAccept])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const next = checkSignup({ username, email, password, acceptsRules: rules, captchaToken: captcha.token }, server)
    setErrors(next)
    setFormError(undefined)
    if (Object.keys(next).length > 0) return

    setBusy(true)
    try {
      const language = i18n.resolvedLanguage as Language | undefined
      const waiting = await register({
        email: email.trim(),
        password,
        username,
        locale: language && languages.includes(language) ? language : undefined,
        captchaToken: captcha.token ?? undefined,
      })
      if (waiting) {
        // The code is on its way: the next step asks for it.
        captcha.reset()
        setBusy(false)
        savePendingSignup(waiting)
        return setPending(waiting)
      }
      signedUp()
    } catch (error) {
      // The server has seen this token: it can't be used again.
      captcha.reset()
      setBusy(false)
      const refused = signupRefusal(error)
      setErrors(refused.errors ?? {})
      setFormError(refused.message)
    }
  }

  function signedUp() {
    // The app opens with the offer to install it, unless they've answered it before.
    offerInstall()
    void navigate(returnPath(location.state), { replace: true })
  }

  const address = `@${username || t('auth.register.addressPlaceholder')}@${server.host}`

  if (pending) {
    return (
      <SignupCodeStep
        pending={pending}
        captchaSiteKey={server.captcha?.siteKey ?? null}
        onPending={(next) => {
          savePendingSignup(next)
          setPending(next)
        }}
        onBack={(message, field) => {
          setPending(null)
          setFormError(message === undefined ? undefined : { said: message })
          setErrors(field ? { [field]: field === 'email' ? 'emailTaken' : 'nameTaken' } : {})
        }}
        onSignedIn={signedUp}
      />
    )
  }

  return (
    <Card as="main" className={styles.card}>
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('auth.register.title')}</h1>
        <p className={styles.subtitle}>
          <Trans i18nKey="auth.register.subtitle" values={{ host: server.host }} components={{ b: <b /> }} />
        </p>
      </div>

      <form className={styles.form} onSubmit={(e) => void onSubmit(e)} noValidate>
        {formError && (
          <p className={styles.formError} role="alert">
            {errorAt(formError)}
          </p>
        )}
        <TextField
          label={t('auth.fields.username')}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={30}
          suffix={`@${server.host}`}
          value={username}
          onChange={(e) => setUsername(asUsername(e.target.value))}
          hint={
            <>
              {t('auth.register.usernameHint')}
              <br />
              {t('auth.register.address')} <span className={styles.address}>{address}</span>
            </>
          }
          required
          error={errorAt(errors.username)}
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
          error={errorAt(errors.email)}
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
          error={errorAt(errors.password)}
        />

        {asksRules && (
          <div>
            <label className={styles.check}>
              <input
                ref={rulesBox}
                type="checkbox"
                checked={rules}
                onChange={(e) => {
                  setRules(e.target.checked)
                  setErrors((current) => ({ ...current, rules: undefined }))
                }}
                required
                aria-invalid={errors.rules ? true : undefined}
                aria-describedby={errors.rules ? rulesErrorId : undefined}
              />
              <span>
                <Trans
                  i18nKey="auth.register.acceptRules"
                  components={{ a: <RulesLink server={server} onAccept={rules ? undefined : acceptRules} /> }}
                />
              </span>
            </label>
            {errors.rules && (
              <p id={rulesErrorId} className={styles.checkError} role="alert">
                {errorAt(errors.rules)}
              </p>
            )}
          </div>
        )}

        {server.captcha && (
          <Captcha ref={captcha.ref} siteKey={server.captcha.siteKey} onToken={(token) => {
              captcha.setToken(token)
              // Solved: the "confirm you're not a robot" message no longer applies.
              if (token) setErrors((current) => ({ ...current, captcha: undefined }))
            }} error={errorAt(errors.captcha)} />
        )}

        <Button type="submit" className={styles.submit} disabled={busy}>
          {t('auth.register.submit')}
        </Button>
      </form>

      <hr className={styles.divider} />
      <p className={styles.switch}>
        {t('auth.register.haveAccount')} <Link to="/login" state={location.state}>{t('auth.register.toLogin')}</Link>
      </p>
    </Card>
  )
}

/** Shown instead of the form when the server's admin has closed sign-ups. */
function RegistrationClosed({ server }: { server: InstanceInfo }) {
  const { t } = useTranslation()
  const location = useLocation()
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
        {t('auth.register.haveAccount')} <Link to="/login" state={location.state}>{t('auth.register.toLogin')}</Link>
      </p>
    </Card>
  )
}
