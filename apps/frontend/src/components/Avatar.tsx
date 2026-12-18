import type { CSSProperties } from 'react'
import styles from './Avatar.module.css'
import { BannedAvatar } from './BannedAvatar'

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
  /** A persona's: a dashed ring, so nobody takes it for a person's own avatar. */
  dashed?: boolean
  /** Banned on this server: the banned picture, whatever the picture or letter. */
  banned?: boolean
  className?: string
}

/** Picture avatar, or a letter on a theme colour when there is no picture. */
export function Avatar({ initial, color, src, size = 44, shape = 'round', ring = false, dashed = false, banned = false, className }: Props) {
  const style = {
    '--avatar-size': `${size}px`,
    '--avatar-bg': `var(--color-${banned ? 'neutral' : color})`,
  } as CSSProperties
  return (
    <span
      className={[styles.avatar, shape === 'square' && styles.square, ring && styles.ring, dashed && styles.dashed, className]
        .filter(Boolean)
        .join(' ')}
      style={style}
      aria-hidden="true"
      data-persona={dashed || undefined}
    >
      {banned ? <BannedAvatar /> : src ? <img src={src} alt="" className={styles.image} /> : initial}
    </span>
  )
}
