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
  if (images.length === 0) return null
  return (
    <>
      <ul className={styles.previews} data-size={size} aria-label={t(draft.kind === 'post' ? 'composer.attached' : 'comments.attached', { count: images.length })}>
        {images.map((image, n) => (
          <li key={image.id} className={styles.preview} data-selected={altFor === image.id || undefined}>
            <img src={image.url} alt={image.altText || t('composer.imageN', { n: n + 1 })} className={styles.thumb} />
            <button
              type="button"
              className={styles.remove}
              disabled={draft.locked}
              aria-label={t('composer.removeImage', { n: n + 1 })}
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
              aria-label={t('composer.describeImage', { n: n + 1 })}
              onClick={() => draft.setAltFor(altFor === image.id ? null : image.id)}
            >
              {t('composer.alt')}
            </button>
          </li>
        ))}
      </ul>

      {altImage && (
        <div className={styles.altField}>
          <label htmlFor={altId} className={styles.altLabel}>
            {t('composer.altLabel', { n: images.indexOf(altImage) + 1 })}
          </label>
          <input
            id={altId}
            className={styles.altInput}
            value={altImage.altText}
            readOnly={draft.locked}
            maxLength={1500}
            placeholder={t('composer.altPlaceholder')}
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
