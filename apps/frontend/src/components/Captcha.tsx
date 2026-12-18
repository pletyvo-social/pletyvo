import HCaptcha from '@hcaptcha/react-hcaptcha'
import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './Captcha.module.css'

type Props = {
  siteKey: string
  /** The widget's token once solved; null when it expires or fails. */
  onToken: (token: string | null) => void
  error?: string
  ref?: Ref<HCaptcha>
  /** No checkbox: it runs on `execute()`, showing a challenge only when needed. */
  invisible?: boolean
}

/**
 * hCaptcha's widget, shown only when the server turns it on. A third-party
 * script from hcaptcha.com; its Sentry error reporting is off.
 */
export function Captcha({ siteKey, onToken, error, ref, invisible = false }: Props) {
  const { i18n } = useTranslation()
  return (
    // An invisible widget takes no room: only the checkbox needs it kept.
    <div className={invisible ? undefined : styles.captcha}>
      <HCaptcha
        ref={ref}
        sitekey={siteKey}
        size={invisible ? 'invisible' : 'normal'}
        languageOverride={i18n.resolvedLanguage}
        sentry={false}
        onVerify={(token) => onToken(token)}
        onExpire={() => onToken(null)}
        onChalExpired={() => onToken(null)}
        onError={() => onToken(null)}
      />
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
