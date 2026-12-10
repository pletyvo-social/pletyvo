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
}

/**
 * hCaptcha's widget, shown only when the server turns it on. A third-party
 * script from hcaptcha.com; its Sentry error reporting is off.
 */
export function Captcha({ siteKey, onToken, error, ref }: Props) {
  const { i18n } = useTranslation()
  return (
    <div className={styles.captcha}>
      <HCaptcha
        ref={ref}
        sitekey={siteKey}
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
