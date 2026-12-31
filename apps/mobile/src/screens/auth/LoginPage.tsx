import { signIn } from '@pletyvo/api-client/api'
import { useInstance } from '@pletyvo/core/instance'
import { checkSignIn, errorAt, type FormErrors, type Refusal, signInRefusal } from '@pletyvo/core/signInForms'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type TextInputInstance, View } from 'react-native'
import { open } from '../../shell/open'
import { useSession } from '../../shell/Session'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { AuthScreen } from './AuthScreen'
import { Intro } from './Intro'
import { useServer } from './ServerProvider'
import { useCaptcha } from './useCaptcha'

export function LoginPage() {
  const { t } = useTranslation()
  return (
    <AuthScreen title={t('auth.login.title')} said="auth.login.subtitle" below={<Intro />}>
      <LoginForm />
    </AuthScreen>
  )
}

function LoginForm() {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const server = useInstance()
  const { entered } = useSession()
  const { busy, during } = useServer()
  const captcha = useCaptcha(server.captcha?.siteKey)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<FormErrors>({})
  const [{ message, block }, setRefusal] = useState<Refusal>({})
  const emailField = useRef<TextInputInstance>(null)
  const passwordField = useRef<TextInputInstance>(null)

  function show(refused: Refusal) {
    setErrors(refused.errors ?? {})
    setRefusal(refused)
    if (refused.errors?.email) emailField.current?.focus()
    else if (refused.errors?.password) passwordField.current?.focus()
  }

  async function send() {
    const typed = { email, password, captchaToken: null }
    // The captcha comes once the rest is right.
    const missing = checkSignIn(typed, { ...server, captcha: null })
    show({ errors: missing })
    if (busy || Object.keys(missing).length > 0) return
    await during(async () => {
      const captchaToken = server.captcha ? await captcha.ask() : null
      const errors = checkSignIn({ ...typed, captchaToken }, server)
      if (Object.keys(errors).length > 0) return show({ errors })
      try {
        await signIn('/auth/login', { email: email.trim(), password, captchaToken: captchaToken ?? undefined })
        entered()
      } catch (error) {
        show(signInRefusal(error))
      }
    })
  }

  return (
    <>
      {block && (
        <Notice
          error
          title={t('auth.blocked.title', {
            date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(block.until)),
          })}
        >
          {`${t('auth.blocked.reason')} ${block.reason}`}
        </Notice>
      )}
      {message && <Notice error>{errorAt(message)}</Notice>}
      <TextField
        ref={emailField}
        label={t('auth.fields.email')}
        value={email}
        onChangeText={setEmail}
        error={errorAt(errors.email)}
        keyboardType="email-address"
        autoComplete="username"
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
        error={errorAt(errors.password)}
        secret
        autoComplete="current-password"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={() => void send()}
      />
      {errors.captcha && (
        <LiveText size="small" weight="strong" tone="like">
          {errorAt(errors.captcha)}
        </LiveText>
      )}
      <Button busy={busy} onPress={() => void send()}>
        {t('auth.login.submit')}
      </Button>
      <View style={styles.other}>
        <Text tone="muted">{t('auth.login.noAccount')}</Text>
        <Button variant="quiet" onPress={() => open('/register')}>
          {t('auth.login.toRegister')}
        </Button>
      </View>
      {captcha.view}
    </>
  )
}

const useStyles = themed(() => ({
  other: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', marginBottom: -space[2] },
}))
