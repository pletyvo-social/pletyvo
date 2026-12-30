import { languages } from '@pletyvo/i18n'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './LanguageSelect.module.css'

export function LanguageSelect({ showLabel = false, className }: { showLabel?: boolean; className?: string }) {
  const { t, i18n } = useTranslation()
  const id = useId()
  return (
    <span className={[styles.wrap, className].filter(Boolean).join(' ')}>
      <label htmlFor={id} className={showLabel ? styles.label : 'visually-hidden'}>
        {t('settings.language')}
      </label>
      <select
        id={id}
        className={styles.select}
        value={i18n.resolvedLanguage}
        onChange={(e) => void i18n.changeLanguage(e.target.value)}
      >
        {languages.map((lng) => (
          <option key={lng} value={lng} lang={lng}>
            {t(`languages.${lng}`)}
          </option>
        ))}
      </select>
    </span>
  )
}
