import { ApiError, errorText } from '@pletyvo/api-client/api'
import { photosPath } from '@pletyvo/core/albums'
import { initialOf } from '@pletyvo/core/myProfile'
import { formatDay } from '@pletyvo/core/time'
import { useAlbum } from '@pletyvo/core/useAlbum'
import { actorName, avatarColorOf } from '@pletyvo/core/views'
import type { AlbumPhoto } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { AlbumDialog } from '../components/AlbumDialog'
import { Button } from '../components/Button'
import { CaptionDialog } from '../components/CaptionDialog'
import { Card } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { Menu, type MenuItem } from '../components/Menu'
import { PhotoViewer, type PhotoViewing } from '../components/PhotoViewer'
import { browserFiles } from '../lib/draftImages'
import { PICTURE_ACCEPT } from '../lib/heic'
import page from './Page.module.css'
import styles from './PhotosPage.module.css'
import own from './AlbumPage.module.css'

/** An album and its photos; its owner adds, captions and removes them. `/albums/:id`. */
export function AlbumPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { id = '' } = useParams()
  const album = useAlbum(id, browserFiles)
  const [editing, setEditing] = useState(false)
  const [captioning, setCaptioning] = useState<AlbumPhoto | null>(null)
  const [removing, setRemoving] = useState<AlbumPhoto | null>(null)
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const { loaded, uploads, room, preparing, notice } = album
  if (loaded.status === 'failed' && loaded.error instanceof ApiError && loaded.error.status === 404) {
    return (
      <Card>
        <p>{t('albums.notFound')}</p>
      </Card>
    )
  }
  if (loaded.status !== 'ready') {
    return (
      <LoadState
        failed={loaded.status === 'failed'}
        message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
        onRetry={album.retry}
      />
    )
  }

  const view = loaded.data
  const owner = actorName(view.owner)
  const locale = i18n.resolvedLanguage ?? 'en'

  function menuFor(photo: AlbumPhoto): MenuItem[] {
    const items: MenuItem[] = []
    // The newest photo stands in until one is chosen: it can be chosen too, to stay.
    if (!view.coverChosen || view.cover?.id !== photo.image.id) {
      items.push({
        id: 'cover',
        label: t('albums.photo.makeCover'),
        icon: 'image',
        onSelect: () => album.makeCover(photo),
      })
    }
    items.push(
      {
        id: 'caption',
        label: photo.caption ? t('albums.photo.editCaption') : t('albums.photo.addCaption'),
        icon: 'pencil',
        onSelect: () => setCaptioning(photo),
      },
      { id: 'remove', label: t('albums.photo.remove'), icon: 'trash', onSelect: () => setRemoving(photo) },
    )
    return items
  }

  const photos = view.photos.map((photo) => ({ ...photo.image, caption: photo.caption }))
  const about = {
    name: owner,
    detail: view.title,
    avatar: { initial: initialOf(owner), color: avatarColorOf(view.owner.handle) },
  }

  return (
    <main className={page.stack} data-unsent={uploads.length > 0 || preparing || undefined}>
      <div className={styles.heading}>
        <Link to={photosPath(view.isOwner ? undefined : view.owner.username)} className={styles.back}>
          <Icon name="chevronLeft" size={16} />
          {t('albums.backToPhotos', { name: owner })}
        </Link>
        <div className={styles.titleRow}>
          <div className={styles.titles}>
            <h1 className={styles.title}>{view.title}</h1>
            {view.description && <p className={styles.description}>{view.description}</p>}
            <p className={styles.summary}>
              {t('albums.photos', { count: view.photoCount })} ·{' '}
              {t('albums.updated', { date: formatDay(view.updatedAt, locale) })}
            </p>
          </div>
          {view.isOwner && (
            <div className={styles.actions}>
              <input
                ref={fileInput}
                type="file"
                accept={PICTURE_ACCEPT}
                multiple
                className="visually-hidden"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  void album.pick([...(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
              <Button className={styles.create} disabled={room === 0 || preparing} onClick={() => fileInput.current?.click()}>
                <Icon name="plus" size={18} />
                {t(preparing ? 'composer.preparing' : 'albums.addPhotos')}
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                {t('albums.edit')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {photos.length === 0 && uploads.length === 0 ? (
        <Card>
          <p className={page.mutedText}>{view.isOwner ? t('albums.emptyAlbumMine') : t('albums.emptyAlbum')}</p>
        </Card>
      ) : (
        <ul className={styles.grid} aria-label={t('albums.photosLabel')}>
          {view.photos.map((photo, n) => (
            <li key={photo.image.id} className={own.item}>
              <button
                type="button"
                className={styles.tile}
                aria-haspopup="dialog"
                aria-label={
                  photo.image.altText || photo.caption || t('albums.openPhoto', { n: n + 1, count: photos.length })
                }
                onClick={() => setViewing({ photos, index: n, about })}
              >
                <img
                  src={photo.image.smallUrl}
                  alt=""
                  className={styles.tileImage}
                  loading="lazy"
                  decoding="async"
                />
              </button>
              {view.cover?.id === photo.image.id && view.photoCount > 1 && (
                <span className={own.coverMark}>{t('albums.photo.cover')}</span>
              )}
              {view.isOwner && (
                <span className={own.menu}>
                  <Menu
                    items={menuFor(photo)}
                    label={t('albums.photo.menu', { n: n + 1 })}
                    buttonClassName={own.menuButton}
                  />
                </span>
              )}
            </li>
          ))}
          {uploads.map((upload) => (
            <li key={upload.key} className={own.item} data-status={upload.status}>
              <span className={`${styles.tile} ${own.pending}`}>
                <img src={upload.url} alt="" className={styles.tileImage} />
                <span className={own.progress}>
                  {upload.status === 'uploading' ? (
                    <>
                      <span className={own.bar} aria-hidden="true" />
                      {t('albums.uploading')}
                    </>
                  ) : (
                    <>
                      <span className={own.failed} title={upload.error}>
                        {t('albums.uploadFailed')}
                      </span>
                      <span className={own.retryRow}>
                        <button type="button" className={own.small} onClick={() => album.again(upload)}>
                          {t('albums.retryUpload')}
                        </button>
                        <button
                          type="button"
                          className={own.small}
                          aria-label={t('albums.dropUpload', { name: upload.file.name })}
                          onClick={() => album.drop(upload)}
                        >
                          <Icon name="close" size={16} />
                        </button>
                      </span>
                    </>
                  )}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <PhotoViewer viewing={viewing} onChange={setViewing} />
      {view.isOwner && (
        <>
          {/* Over the page, not in it: a message doesn't push the photos down. */}
          <div className={own.notices} role="status">
            {notice && (
              <p className={own.notice}>
                <span>{notice}</span>
                <button
                  type="button"
                  className={own.noticeClose}
                  aria-label={t('photo.close')}
                  onClick={album.quiet}
                >
                  <Icon name="close" size={16} />
                </button>
              </p>
            )}
          </div>
          <AlbumDialog
            open={editing}
            album={view}
            onClose={() => setEditing(false)}
            onSaved={(now) => {
              album.edited(now)
              setEditing(false)
            }}
            onDeleted={() => navigate(photosPath(undefined), { replace: true })}
          />
          <CaptionDialog
            open={captioning !== null}
            caption={captioning?.caption ?? null}
            onClose={() => setCaptioning(null)}
            onSave={async (caption) => {
              if (!captioning) return
              await album.caption(captioning, caption)
              setCaptioning(null)
            }}
          />
          <ConfirmDialog
            open={removing !== null}
            title={t('albums.photo.removeTitle')}
            confirmLabel={t('albums.photo.removeConfirm')}
            onCancel={() => setRemoving(null)}
            onConfirm={() => {
              if (removing) album.remove(removing)
              setRemoving(null)
            }}
          >
            <p>{t('albums.photo.removeBody')}</p>
          </ConfirmDialog>
        </>
      )}
    </main>
  )
}
