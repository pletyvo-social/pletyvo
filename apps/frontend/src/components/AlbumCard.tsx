import type { Image } from '@pletyvo/types'
import { Link } from 'react-router'
import { Icon } from './Icon'
import styles from './AlbumCard.module.css'

type Props = {
  to: string
  title: string
  /** "18 photos · updated 3 December". */
  detail: string
  /** The cover first; an empty album has none. */
  previews: Image[]
  /** Three previews as a mosaic (the photos page); else the cover alone (the profile). */
  mosaic?: boolean
}

/** An album in a grid: its pictures, name and count, as one link. */
export function AlbumCard({ to, title, detail, previews, mosaic = false }: Props) {
  const shown = mosaic && previews.length >= 3 ? previews.slice(0, 3) : previews.slice(0, 1)
  return (
    <Link to={to} className={styles.card} data-mosaic={mosaic || undefined}>
      <span className={styles.pictures} data-count={shown.length}>
        {shown.length === 0 ? (
          <Icon name="image" size={28} className={styles.empty} />
        ) : (
          shown.map((image) => (
            <img key={image.id} src={image.smallUrl} alt="" className={styles.picture} loading="lazy" decoding="async" />
          ))
        )}
      </span>
      <span className={styles.text}>
        <b className={styles.title}>{title}</b>
        <span className={styles.detail}>{detail}</span>
      </span>
    </Link>
  )
}

/** The same card's shape while the albums load, so nothing moves when they come. */
export function AlbumCardPlaceholder({ mosaic = false }: { mosaic?: boolean }) {
  return (
    <span className={styles.card} data-mosaic={mosaic || undefined} aria-hidden="true">
      <span className={styles.pictures} data-count={0} />
      <span className={styles.text}>
        <b className={`${styles.title} ${styles.shimmer}`}>&nbsp;</b>
        <span className={`${styles.detail} ${styles.shimmer}`}>&nbsp;</span>
      </span>
    </span>
  )
}
