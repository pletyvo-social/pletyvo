import '@videojs/react/video/skin.css'
import '@videojs/react/i18n/locales/uk/register'
import { createI18n } from '@videojs/react/i18n'
import { Video, VideoPlayer as Player, VideoSkin } from '@videojs/react/video'
import { useTranslation } from 'react-i18next'
import type { Image } from '../lib/views'
import styles from './VideoTile.module.scss'

/*
 * Video.js 10, in a chunk of its own: loaded once a page shows a video
 * (VideoTile). Only the languages of the app are taken from it.
 */
const { I18nProvider } = createI18n()

/** Plays `media.video` at once: it takes the place of the poster just clicked. */
export default function VideoPlayer({ media }: { media: Image & { video: NonNullable<Image['video']> } }) {
  const { i18n } = useTranslation()
  return (
    <I18nProvider locale={i18n.resolvedLanguage ?? 'en'}>
      <Player poster={media.url}>
        <VideoSkin className={styles.player}>
          <Video
            src={media.video.url}
            aria-label={media.altText ?? undefined}
            autoPlay
            playsInline
            // One at a time: another one playing on the page stops.
            onPlay={(e) => {
              for (const other of document.querySelectorAll('video')) if (other !== e.currentTarget) other.pause()
            }}
          />
        </VideoSkin>
      </Player>
    </I18nProvider>
  )
}
