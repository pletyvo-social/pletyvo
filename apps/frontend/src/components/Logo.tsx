import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import wordmark from '../assets/brand/wordmark.svg'
import styles from './Logo.module.css'

/**
 * The Cyrillic wordmark is a vector drawing (Comfortaa-based), tinted with
 * a theme colour through a CSS mask. Other languages get the Latin name set
 * in self-hosted Comfortaa.
 */
export function Logo({ size = 22 }: { size?: number }) {
  const { t, i18n } = useTranslation()
  const cyrillic = i18n.resolvedLanguage === 'uk'

  return (
    <Link to="/feed" className={styles.logo} aria-label={t('app.home')}>
      {cyrillic ? (
        <span
          className={styles.mark}
          style={{
            height: size,
            width: size * (224 / 31),
            maskImage: `url(${wordmark})`,
            WebkitMaskImage: `url(${wordmark})`,
          }}
        />
      ) : (
        <span className={styles.text} style={{ fontSize: size * 1.1 }}>
          pletyvo
        </span>
      )}
    </Link>
  )
}
