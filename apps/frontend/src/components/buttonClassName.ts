import styles from './Button.module.css'

export type ButtonVariant = 'primary' | 'secondary'
export type ButtonSize = 'sm' | 'md'

/** The button look, also for links that should read as buttons. */
export function buttonClassName(variant: ButtonVariant = 'primary', size: ButtonSize = 'md', className?: string) {
  return [styles.button, styles[variant], styles[size], className].filter(Boolean).join(' ')
}
