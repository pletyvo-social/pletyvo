import type { CSSProperties } from 'react'
import type { AvatarColor } from '../mocks/data'
import styles from './Avatar.module.css'

type Props = {
  initial: string
  color: AvatarColor
  /** px; can be overridden from CSS through `--avatar-size` */
  size?: number
  shape?: 'round' | 'square'
  ring?: boolean
  className?: string
}

/** Letter avatar until uploads exist. Colours come from theme tokens. */
export function Avatar({ initial, color, size = 44, shape = 'round', ring = false, className }: Props) {
  const style = {
    '--avatar-size': `${size}px`,
    '--avatar-bg': `var(--color-${color})`,
  } as CSSProperties
  return (
    <span
      className={[styles.avatar, shape === 'square' && styles.square, ring && styles.ring, className]
        .filter(Boolean)
        .join(' ')}
      style={style}
      aria-hidden="true"
    >
      {initial}
    </span>
  )
}
