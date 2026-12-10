import { useId, type ReactNode, type TextareaHTMLAttributes } from 'react'
import styles from './TextField.module.css'

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> & {
  label: string
  hint?: ReactNode
  error?: string
  /** Shown at the end of the label row, e.g. a character counter. */
  aside?: ReactNode
}

/** Multi-line twin of TextField, with the same look and wiring. */
export function TextAreaField({ label, hint, error, aside, className, rows = 4, ...rest }: Props) {
  const id = useId()
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined

  return (
    <div className={[styles.field, className].filter(Boolean).join(' ')}>
      <div className={styles.labelRow}>
        <label htmlFor={id} className={styles.label}>
          {label}
        </label>
        {aside}
      </div>
      <div className={[styles.control, styles.multiline, error && styles.invalid].filter(Boolean).join(' ')}>
        <textarea
          id={id}
          rows={rows}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`${styles.input} ${styles.textarea}`}
          {...rest}
        />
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
