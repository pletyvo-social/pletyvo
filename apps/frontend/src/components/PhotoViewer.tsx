import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from './Icon'
import styles from './PhotoViewer.module.css'

/** One picture the viewer shows: the full one, and the small one while it loads. */
export type Photo = {
  url: string
  smallUrl?: string
  width?: number
  height?: number
  altText?: string | null
}

/** What is open: the pictures, and which of them. */
export type PhotoViewing = { photos: Photo[]; index: number }

type Props = {
  viewing: PhotoViewing | null
  onChange: (viewing: PhotoViewing | null) => void
}

/** How far a finger moves sideways before it turns the page. */
const SWIPE = 48

/**
 * A picture over the page, at full size: a post's photos (with previous and
 * next), an avatar or a cover. Built on <dialog>, so focus stays inside,
 * Escape closes and focus goes back to the picture that opened it. Arrow
 * keys and a swipe go through a post's photos.
 */
export function PhotoViewer({ viewing, onChange }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const touchX = useRef<number | null>(null)
  const open = viewing !== null

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  const count = viewing?.photos.length ?? 0
  const index = viewing?.index ?? 0
  const photo = viewing?.photos[index]
  const go = (step: number) => {
    if (viewing && count > 1) onChange({ ...viewing, index: (index + step + count) % count })
  }
  const close = () => onChange(null)

  return (
    <dialog
      ref={ref}
      className={styles.viewer}
      data-backdrop
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClose={() => {
        if (open) close()
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') go(1)
        else if (e.key === 'ArrowLeft') go(-1)
      }}
      onClick={(e) => {
        // A click beside the picture closes, as on a backdrop.
        if (e.target instanceof HTMLElement && e.target.dataset.backdrop !== undefined) close()
      }}
    >
      {photo && (
        <div
          className={styles.stage}
          data-backdrop
          onTouchStart={(e) => {
            touchX.current = e.touches[0]?.clientX ?? null
          }}
          onTouchEnd={(e) => {
            const start = touchX.current
            const end = e.changedTouches[0]?.clientX
            touchX.current = null
            if (start === null || end === undefined || Math.abs(end - start) < SWIPE) return
            go(end < start ? 1 : -1)
          }}
        >
          <div className={styles.bar}>
            <h2 id={titleId} className={styles.title}>
              {count > 1 ? t('photo.counter', { n: index + 1, count }) : t('photo.title')}
            </h2>
            <a
              href={photo.url}
              target="_blank"
              rel="noopener"
              className={styles.barButton}
              aria-label={t('photo.original')}
            >
              <Icon name="external" size={18} />
              <span className={styles.barLabel}>{t('photo.original')}</span>
            </a>
            <button type="button" className={styles.barButton} onClick={close} autoFocus>
              <Icon name="close" size={20} />
              <span className="visually-hidden">{t('photo.close')}</span>
            </button>
          </div>
          <Picture key={photo.url} photo={photo} />
          {photo.altText && <p className={styles.alt}>{photo.altText}</p>}
          {count > 1 && (
            <>
              <button
                type="button"
                className={`${styles.step} ${styles.previous}`}
                onClick={() => go(-1)}
                aria-label={t('photo.previous')}
              >
                <Icon name="chevronLeft" size={24} />
              </button>
              <button
                type="button"
                className={`${styles.step} ${styles.next}`}
                onClick={() => go(1)}
                aria-label={t('photo.next')}
              >
                <Icon name="chevronRight" size={24} />
              </button>
            </>
          )}
        </div>
      )}
    </dialog>
  )
}

/**
 * The full picture, over its small copy until it has loaded. Never cropped.
 * If the full one can't load, the small one shows sharp, with a way to try again.
 */
function Picture({ photo }: { photo: Photo }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const size = photo.width && photo.height ? { width: photo.width, height: photo.height } : {}
  return (
    <div className={styles.frame} data-backdrop>
      {photo.smallUrl && state !== 'loaded' && (
        <img
          src={photo.smallUrl}
          alt={state === 'failed' ? (photo.altText ?? '') : ''}
          className={state === 'failed' ? styles.image : `${styles.image} ${styles.placeholder}`}
          {...size}
        />
      )}
      {state !== 'failed' && (
        <img
          key={attempt}
          src={photo.url}
          alt={photo.altText ?? ''}
          className={styles.image}
          data-loaded={state === 'loaded'}
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
          {...size}
        />
      )}
      {state === 'failed' && (
        <div className={styles.failed} role="alert">
          <p>{t('photo.failed')}</p>
          <button
            type="button"
            className={styles.retry}
            onClick={() => {
              setState('loading')
              setAttempt((n) => n + 1)
            }}
          >
            {t('app.retry')}
          </button>
        </div>
      )}
    </div>
  )
}
