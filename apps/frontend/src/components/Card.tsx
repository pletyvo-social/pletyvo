import type { ComponentPropsWithoutRef, ElementType, ReactNode } from 'react'
import styles from './Card.module.css'

type Props<T extends ElementType> = {
  as?: T
  padded?: boolean
} & ComponentPropsWithoutRef<T>

export function Card<T extends ElementType = 'section'>({ as, padded = true, className, ...rest }: Props<T>) {
  const Tag = as ?? 'section'
  return <Tag className={[styles.card, padded && styles.padded, className].filter(Boolean).join(' ')} {...rest} />
}

export function CardTitle({ children, count }: { children: ReactNode; count?: ReactNode }) {
  return (
    <h2 className={styles.title}>
      {children}
      {count != null && <span className={styles.muted}> · {count}</span>}
    </h2>
  )
}
