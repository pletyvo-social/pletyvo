import type { CSSProperties } from 'react'
import styles from './Avatar.module.css'

/** Letter avatar backgrounds are theme tokens, so they follow the palette. */
export type AvatarColor = 'header' | 'active' | 'neutral' | 'badge' | 'header-control'

type Props = {
  initial: string
  color: AvatarColor
  /** Picture URL; the letter shows until there is one. */
  src?: string
  /** px; can be overridden from CSS through `--avatar-size` */
  size?: number
  shape?: 'round' | 'square'
  ring?: boolean
  className?: string
}

/** Picture avatar, or a letter on a theme colour when there is no picture. */
export function Avatar({ initial, color, src, size = 44, shape = 'round', ring = false, className }: Props) {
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
      {src ? <img src={src} alt="" className={styles.image} /> : initial}
    </span>
  )
}
