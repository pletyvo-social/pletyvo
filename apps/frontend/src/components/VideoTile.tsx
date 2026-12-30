import { formatDuration } from '@pletyvo/core/time'
import type { Image } from '@pletyvo/types'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from './Icon'
import styles from './VideoTile.module.scss'

const load = () => import('./VideoPlayer')
const VideoPlayer = lazy(load)

/**
 * A video of a post: its poster with a button that plays it in place.
 * Nothing of the video itself is asked for before that. The player's code
 * comes once the poster shows, so the click plays without waiting (Safari
 * plays sound only right after one).
 */
export function VideoTile({ media, n, count }: { media: Image; n: number; count: number }) {
  const { t } = useTranslation()
  const [playing, setPlaying] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const { video } = media

  useEffect(() => {
    void load().catch(() => {
      // Offline: asked for again when played.
    })
  }, [])
  // The button that had focus is gone: the player takes it, for its keys.
  useEffect(() => {
    if (playing) box.current?.focus()
  }, [playing])

  if (!video) return null
  const poster = (
    <img src={media.url} alt={media.altText ?? ''} width={media.width} height={media.height} loading="lazy" decoding="async" />
  )
  return (
    <div ref={box} tabIndex={-1} className={styles.box} style={{ aspectRatio: `${media.width} / ${media.height}` }}>
      {playing ? (
        <Suspense fallback={poster}>
          <VideoPlayer src={video.url} poster={media.url} label={media.altText ?? undefined} />
        </Suspense>
      ) : (
        <button type="button" className={styles.poster} onClick={() => setPlaying(true)}>
          {poster}
          <span className={styles.play}>
            <Icon name="play" size={30} />
            <span className="visually-hidden">{t('post.playVideo', { n, count })}</span>
          </span>
          <span className={styles.duration}>{formatDuration(video.duration)}</span>
        </button>
      )}
    </div>
  )
}
