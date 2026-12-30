import type { Image } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type PhotoAbout, PhotoViewer, type PhotoViewing } from './PhotoViewer'
import { VideoTile } from './VideoTile'
import styles from './Gallery.module.css'

/**
 * Up to four pictures in a grid; the last one says how many more there are.
 * A picture opens in the viewer, which goes through all of them. Videos go
 * above the pictures, each as wide as the post, and play in place.
 */
export function Gallery({ media, ...rest }: Parameters<typeof Pictures>[0]) {
  const videos = media.filter((item) => item.video)
  const pictures = media.filter((item) => !item.video)
  return (
    <>
      {videos.map((video, n) => (
        <VideoTile key={video.id} media={video} n={n + 1} count={videos.length} />
      ))}
      {pictures.length > 0 && <Pictures media={pictures} {...rest} />}
    </>
  )
}

function Pictures({
  media,
  about,
  size = 'md',
  className,
}: {
  media: Image[]
  about: () => PhotoAbout
  /** `sm` for a shared post or a comment: not as tall. */
  size?: 'md' | 'sm'
  className?: string
}) {
  const { t } = useTranslation()
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)
  const shown = media.slice(0, 4)
  const more = media.length - shown.length
  const single = media.length === 1 ? media[0] : undefined
  return (
    <div
      className={className ? `${styles.gallery} ${className}` : styles.gallery}
      data-count={shown.length}
      data-size={size}
      style={single ? { aspectRatio: `${single.width} / ${single.height}` } : undefined}
    >
      {shown.map((image, n) => (
        <a
          key={image.id}
          href={image.url}
          target="_blank"
          rel="noopener"
          className={styles.tile}
          aria-label={image.altText ? undefined : t('post.openImage', { n: n + 1, count: media.length })}
          aria-haspopup="dialog"
          onClick={(e) => {
            // A new tab when asked for one (Ctrl, ⌘, Shift, middle button).
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            setViewing({ photos: media, index: n, about: about() })
          }}
        >
          <img
            src={image.smallUrl}
            alt={image.altText ?? ''}
            width={image.width}
            height={image.height}
            loading="lazy"
            decoding="async"
          />
          {image.altText && (
            <span className={styles.altBadge} aria-hidden="true">
              ALT
            </span>
          )}
          {more > 0 && n === shown.length - 1 && (
            <span className={styles.more} aria-hidden="true">
              +{more}
            </span>
          )}
        </a>
      ))}
      <PhotoViewer viewing={viewing} onChange={setViewing} />
    </div>
  )
}
