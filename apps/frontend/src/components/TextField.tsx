import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from './Icon'
import styles from './TextField.module.css'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'size'> & {
  label: string
  hint?: ReactNode
  error?: string
  /** Invalid look without an error text of its own, e.g. when one message covers several fields. */
  invalid?: boolean
  /** Fixed text after the value, e.g. `@server` for a username. */
  suffix?: string
  /** Fixed text before the value, e.g. `@` for an address. */
  lead?: string
  /** Label row extra, e.g. a "Forgot password?" link. */
  aside?: ReactNode
}

/** Labelled input with hint and error text wired up for screen readers. */
export function TextField({ label, hint, error, invalid, suffix, lead, aside, type = 'text', className, ...rest }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const [revealed, setRevealed] = useState(false)
  const isPassword = type === 'password'
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined

  return (
    <div className={[styles.field, className].filter(Boolean).join(' ')}>
      <div className={styles.labelRow}>
        <label htmlFor={id} className={styles.label}>
          {label}
        </label>
        {aside}
      </div>
      <div className={[styles.control, (error || invalid) && styles.invalid].filter(Boolean).join(' ')}>
        {lead && (
          <span className={styles.lead} aria-hidden="true">
            {lead}
          </span>
        )}
        <input
          id={id}
          type={isPassword && revealed ? 'text' : type}
          aria-invalid={error || invalid ? true : undefined}
          aria-describedby={describedBy}
          className={styles.input}
          {...rest}
        />
        {suffix && (
          <span className={styles.suffix} aria-hidden="true">
            {suffix}
          </span>
        )}
        {isPassword && (
          <button
            type="button"
            className={styles.reveal}
            aria-pressed={revealed}
            aria-label={t('auth.showPassword')}
            title={t('auth.showPassword')}
            onClick={() => setRevealed((v) => !v)}
          >
            <Icon name={revealed ? 'eyeOff' : 'eye'} size={20} />
          </button>
        )}
      </div>
      {hint && (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  )
}
