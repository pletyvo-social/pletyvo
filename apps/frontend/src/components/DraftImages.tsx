import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import type { DraftImages } from '../lib/draftImages'
import { Icon } from './Icon'
import styles from './DraftImages.module.css'

/**
 * The picked pictures as small previews, each with a button that removes it
 * and one that opens the field for its description, under them.
 */
export function DraftImagePreviews({ draft, size = 'md' }: { draft: DraftImages; size?: 'md' | 'sm' }) {
  const { t } = useTranslation()
  const altId = useId()
  const { images, altFor } = draft
  const altImage = images.find((i) => i.id === altFor)
  const preparing = draft.converting && (
    <p className={styles.preparing} role="status">
      {t('composer.preparing')}
    </p>
  )
  if (images.length === 0) return preparing || null
  return (
    <>
      <ul className={styles.previews} data-size={size} aria-label={t(draft.kind === 'post' ? 'composer.attached' : 'comments.attached', { count: images.length })}>
        {images.map((image, n) => (
          <li key={image.id} className={styles.preview} data-selected={altFor === image.id || undefined}>
            {image.video ? (
              <>
                {/* The time in the address has Safari draw the first frame. */}
                <video
                  src={`${image.url}#t=0.1`}
                  className={styles.thumb}
                  aria-label={image.altText || t('composer.videoN', { n: n + 1 })}
                  preload="metadata"
                  muted
                  playsInline
                />
                <span className={styles.duration}>{image.video.duration || <Icon name="play" size={14} />}</span>
              </>
            ) : (
              <img src={image.url} alt={image.altText || t('composer.imageN', { n: n + 1 })} className={styles.thumb} />
            )}
            {image.upload && !image.upload.path && !image.upload.error && (
              <progress
                className={styles.progress}
                max={1}
                value={image.upload.part}
                aria-label={t('composer.uploadOf', { name: image.file.name })}
              />
            )}
            {image.upload?.error && (
              <button
                type="button"
                className={styles.failed}
                disabled={draft.locked}
                title={image.upload.error}
                onClick={() => draft.retry(image)}
              >
                {t('composer.retryUpload')}
                <span className="visually-hidden"> {image.file.name}</span>
              </button>
            )}
            <button
              type="button"
              className={styles.remove}
              disabled={draft.locked}
              aria-label={t(image.video ? 'composer.removeVideo' : 'composer.removeImage', { n: n + 1 })}
              onClick={() => draft.remove(image)}
            >
              <Icon name="close" size={16} />
            </button>
            <button
              type="button"
              className={styles.alt}
              disabled={draft.locked}
              data-done={image.altText.trim() ? true : undefined}
              aria-expanded={altFor === image.id}
              aria-label={t(image.video ? 'composer.describeVideo' : 'composer.describeImage', { n: n + 1 })}
              onClick={() => draft.setAltFor(altFor === image.id ? null : image.id)}
            >
              {t('composer.alt')}
            </button>
          </li>
        ))}
      </ul>
      {preparing}

      {altImage && (
        <div className={styles.altField}>
          <label htmlFor={altId} className={styles.altLabel}>
            {t(altImage.video ? 'composer.altLabelVideo' : 'composer.altLabel', { n: images.indexOf(altImage) + 1 })}
          </label>
          <input
            id={altId}
            className={styles.altInput}
            value={altImage.altText}
            readOnly={draft.locked}
            maxLength={1500}
            placeholder={t(altImage.video ? 'composer.altPlaceholderVideo' : 'composer.altPlaceholder')}
            onChange={(e) => draft.setAlt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                draft.setAltFor(null)
              }
            }}
            autoFocus
          />
        </div>
      )}
    </>
  )
}
