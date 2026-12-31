import { register } from '@pletyvo/api-client/api'
import { loadPendingSignup, type PendingSignup, savePendingSignup } from '@pletyvo/api-client/pendingSignup'
import { useInstance } from '@pletyvo/core/instance'
import { asUsername, checkSignup, errorAt, type FormErrors, MIN_PASSWORD, type Refusal, signupRefusal } from '@pletyvo/core/signInForms'
import type { Language } from '@pletyvo/i18n'
import { Stack } from 'expo-router'
import { useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Linking, type TextInputInstance, View } from 'react-native'
import { open } from '../../shell/open'
import { useSession } from '../../shell/Session'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { CheckRow } from '../../ui/Choice'
import { Icon } from '../../ui/Icon'
import { Notice } from '../../ui/Notice'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { AuthScreen } from './AuthScreen'
import { CodeStep } from './CodeStep'
import { RulesSheet } from './RulesSheet'
import { SERVERS_URL } from './ServerPage'
import { useServer } from './ServerProvider'
import { useCaptcha } from './useCaptcha'

export function RegisterPage() {
  return (
    <AuthScreen said="auth.register.subtitle">
      <SignUp />
    </AuthScreen>
  )
}

function SignUp() {
  return useInstance().registrationOpen ? <RegisterForm /> : <Closed />
}

function RegisterForm() {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const server = useInstance()
  const { entered } = useSession()
  const { busy, during } = useServer()
  const captcha = useCaptcha(server.captcha?.siteKey)
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [errors, setErrors] = useState<FormErrors>({})
  const [message, setMessage] = useState<Refusal['message']>()
  const [reading, setReading] = useState(false)
  /** On a server that confirms addresses: the sign-up that waits for its code. */
  const [pending, setPending] = useState<PendingSignup | null>(loadPendingSignup)
  const nameField = useRef<TextInputInstance>(null)
  const emailField = useRef<TextInputInstance>(null)
  const passwordField = useRef<TextInputInstance>(null)

  function show(refused: Refusal) {
    const wrong = refused.errors ?? {}
    setErrors(wrong)
    setMessage(refused.message)
    const field = wrong.username ? nameField : wrong.email ? emailField : wrong.password ? passwordField : null
    field?.current?.focus()
  }

  function accept(yes: boolean) {
    setAccepted(yes)
    setErrors((current) => ({ ...current, rules: undefined }))
  }

  async function send() {
    const typed = { username, email, password, acceptsRules: accepted, captchaToken: null }
    // The captcha comes once the rest is right.
    const wrong = checkSignup(typed, { ...server, captcha: null })
    show({ errors: wrong })
    if (busy || Object.keys(wrong).length > 0) return
    await during(async () => {
      const captchaToken = server.captcha ? await captcha.ask() : null
      const missing = checkSignup({ ...typed, captchaToken }, server)
      if (Object.keys(missing).length > 0) return show({ errors: missing })
      try {
        const waiting = await register({
          email: email.trim(),
          password,
          username,
          locale: i18n.language as Language,
          captchaToken: captchaToken ?? undefined,
        })
        if (!waiting) return entered()
        // The code is on its way: the next step asks for it.
        savePendingSignup(waiting)
        setPending(waiting)
      } catch (error) {
        show(signupRefusal(error))
      }
    })
  }

  if (pending) {
    return (
      <>
        <Stack.Screen options={{ title: t('auth.code.title') }} />
        <CodeStep
          pending={pending}
          onPending={(next) => {
            savePendingSignup(next)
            setPending(next)
          }}
          onBack={(said, field) => {
            setPending(null)
            setMessage(said === undefined ? undefined : { said })
            setErrors(field ? { [field]: field === 'email' ? 'emailTaken' : 'nameTaken' } : {})
          }}
        />
      </>
    )
  }

  const address = `@${username || t('auth.register.addressPlaceholder')}@${server.host}`
  return (
    <>
      <Stack.Screen options={{ title: t('auth.register.title') }} />
      {message && <Notice error>{errorAt(message)}</Notice>}
      <TextField
        ref={nameField}
        label={t('auth.fields.username')}
        value={username}
        onChangeText={(typed) => setUsername(asUsername(typed))}
        maxLength={30}
        hint={`${t('auth.register.usernameHint')}\n${t('auth.register.address')} ${address}`}
        error={errorAt(errors.username)}
        // One signs in with the email: that is what the phone should keep with the password.
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => emailField.current?.focus()}
      />
      <TextField
        ref={emailField}
        label={t('auth.fields.email')}
        value={email}
        onChangeText={setEmail}
        hint={t('auth.register.emailHint')}
        error={errorAt(errors.email)}
        keyboardType="email-address"
        autoComplete="email"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => passwordField.current?.focus()}
      />
      <TextField
        ref={passwordField}
        label={t('auth.fields.password')}
        value={password}
        onChangeText={setPassword}
        hint={t('auth.register.passwordHint', { min: MIN_PASSWORD })}
        error={errorAt(errors.password)}
        secret
        autoComplete="new-password"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
      />
      {server.rules.length > 0 && (
        <View>
          <CheckRow label={t('auth.register.acceptRules').replaceAll(/<\/?a>/g, '')} checked={accepted} onChange={accept} />
          {errors.rules && (
            <LiveText size="tiny" weight="strong" tone="like">
              {errorAt(errors.rules)}
            </LiveText>
          )}
          <Button variant="quiet" size="sm" style={styles.read} onPress={() => setReading(true)}>
            {t('auth.serverRules')}
          </Button>
          <RulesSheet
            server={server}
            open={reading}
            onClose={() => setReading(false)}
            onAccept={accepted ? undefined : () => accept(true)}
          />
        </View>
      )}
      {errors.captcha && (
        <LiveText size="small" weight="strong" tone="like">
          {errorAt(errors.captcha)}
        </LiveText>
      )}
      <Button busy={busy} onPress={() => void send()}>
        {t('auth.register.submit')}
      </Button>
      <HaveAccount />
      {captcha.view}
    </>
  )
}

function HaveAccount() {
  const { t } = useTranslation()
  const styles = useStyles()
  return (
    <View style={styles.other}>
      <Text tone="muted">{t('auth.register.haveAccount')}</Text>
      <Button variant="quiet" onPress={() => open('/login')}>
        {t('auth.register.toLogin')}
      </Button>
    </View>
  )
}

/** In place of the form when the server's administrators have closed sign-ups. */
function Closed() {
  const { t } = useTranslation()
  const styles = useStyles()
  const { host, registrationClosedMessage } = useInstance()
  return (
    <>
      <Stack.Screen options={{ title: t('auth.register.title') }} />
      <View style={styles.circle}>
        <Icon name="lock" size={26} color="link" />
      </View>
      <Text size="heading" weight="bold" accessibilityRole="header">
        {t('auth.closed.title')}
      </Text>
      <Text>
        <Trans i18nKey="auth.closed.text" values={{ host }} components={{ b: <Text weight="strong" /> }} />
      </Text>
      {registrationClosedMessage && (
        <View accessible style={styles.note}>
          <Text size="small" weight="strong">
            {t('auth.closed.adminNote')}
          </Text>
          <Text>{registrationClosedMessage}</Text>
        </View>
      )}
      <Text weight="strong">{t('auth.closed.otherServerTitle')}</Text>
      <Text tone="muted">{t('auth.closed.otherServerText', { host })}</Text>
      <Button accessibilityRole="link" onPress={() => void Linking.openURL(SERVERS_URL)}>
        {t('auth.closed.findServer')}
      </Button>
      <HaveAccount />
    </>
  )
}

const useStyles = themed((color) => ({
  read: { alignSelf: 'flex-start', marginLeft: -14 },
  other: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', marginBottom: -space[2] },
  circle: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: color.active,
  },
  note: { gap: space[1], padding: space[3], borderRadius: radius.sm, borderCurve: 'continuous', backgroundColor: color.active },
}))
