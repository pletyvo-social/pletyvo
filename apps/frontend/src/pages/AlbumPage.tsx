import { ApiError, errorText } from '@pletyvo/api-client/api'
import { sessionGeneration } from '@pletyvo/api-client/session'
import {
  addPhotos,
  ALBUM_LIMITS,
  atMost,
  type FileProblem,
  photosPath,
  pickPhotos,
  readAlbum,
  removePhoto,
  setCaption,
  updateAlbum,
  uploadAlbumPhoto,
} from '@pletyvo/core/albums'
import { initialOf, LIMITS } from '@pletyvo/core/myProfile'
import { formatDay } from '@pletyvo/core/time'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, avatarColorOf } from '@pletyvo/core/views'
import type { AlbumPhoto, AlbumView } from '@pletyvo/types'
import { useCallback, useEffect, useRef, useState } from 'react'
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
import { isHeic, PICTURE_ACCEPT, readHeic } from '../lib/heic'
import page from './Page.module.css'
import styles from './PhotosPage.module.css'
import own from './AlbumPage.module.css'

/** A photo picked to add, until it is in the album. */
type Upload = {
  key: string
  file: File
  /** A local object URL for the preview. */
  url: string
  status: 'uploading' | 'failed'
  /** Set once the picture is uploaded, so a retry only adds it. */
  mediaId?: string
  error?: string
}

/** Pictures uploaded at once, however many batches they come in. */
const PARALLEL_UPLOADS = 3
/** HEIC photos made JPEGs before they start to upload, so a large pick shows progress. */
const HEIC_BATCH = 5
/** How long a message stays over the page. */
const NOTICE_MS = 8000

/** Runs each change given after the ones before it have been answered, failed or not. */
function useOneAtATime() {
  const last = useRef<Promise<unknown>>(Promise.resolve())
  return useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const turn = last.current.then(run)
    last.current = turn.catch(() => undefined)
    return turn
  }, [])
}

/** An album and its photos; its owner adds, captions and removes them. `/albums/:id`. */
export function AlbumPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { id = '' } = useParams()
  const album = useResource<AlbumView>(`/albums/${encodeURIComponent(id)}`)
  const [uploads, setUploads] = useState<Upload[]>([])
  const [notice, setNotice] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [captioning, setCaptioning] = useState<AlbumPhoto | null>(null)
  const [removing, setRemoving] = useState<AlbumPhoto | null>(null)
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Photos go into the album in the order they were picked, a batch after the one before.
  const adding = useRef<Promise<unknown>>(Promise.resolve())
  const [uploading] = useState(() => atMost(PARALLEL_UPLOADS))
  // Changes to the album go one at a time, so each answer is newer than the one before.
  const inOrder = useOneAtATime()
  // Uploads still waiting stop when the page goes.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // A message goes after a while; the next one replaces it.
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  // Previews still shown are dropped with the page.
  const shown = useRef(uploads)
  useEffect(() => {
    shown.current = uploads
  }, [uploads])
  useEffect(() => () => shown.current.forEach((upload) => URL.revokeObjectURL(upload.url)), [])

  const { loaded } = album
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
  const room = ALBUM_LIMITS.photos - view.photoCount - uploads.length
  const change = (upload: Upload, patch: Partial<Upload>) =>
    setUploads((all) => all.map((item) => (item.key === upload.key ? { ...item, ...patch } : item)))

  /**
   * Uploads a batch, then adds what went up to the album, after any batch
   * picked before it. Uploads picked by someone who has since signed out, or
   * left the page, don't go on.
   */
  async function send(batch: Upload[]) {
    const session = sessionGeneration()
    const stopped = () => !alive.current || sessionGeneration() !== session
    const uploaded = Promise.all(batch.map((upload) => uploading(async () => {
      if (upload.mediaId) return upload.mediaId
      if (stopped()) return null
      try {
        const mediaId = await uploadAlbumPhoto(upload.file, stopped)
        change(upload, { mediaId })
        return mediaId
      } catch (failure) {
        if (stopped()) return null
        const error = errorText(failure)
        change(upload, { status: 'failed', error })
        setNotice(error)
        return null
      }
    })))
    // Its place in line is taken now, while the pictures go up, so a quicker
    // batch picked later still goes in after it.
    const turn = adding.current.then(async () => {
      const ids = await uploaded
      const done = batch.flatMap((upload, n) => (ids[n] ? [{ upload, mediaId: ids[n] }] : []))
      if (done.length > 0 && !stopped()) await inOrder(() => attach(done))
    })
    adding.current = turn.catch(() => undefined)
    await turn
  }

  /** Adds uploaded pictures; those that went in leave the uploads, the others can be tried again. */
  async function attach(done: { upload: Upload; mediaId: string }[]) {
    const settle = (mediaIds: Iterable<string>) => {
      const ids = new Set(mediaIds)
      const gone = done.filter((item) => ids.has(item.mediaId))
      const keys = new Set(gone.map((item) => item.upload.key))
      setUploads((all) => all.filter((item) => !keys.has(item.key)))
      gone.forEach((item) => URL.revokeObjectURL(item.upload.url))
    }
    try {
      await addPhotos(
        view.id,
        done.map((item) => item.mediaId),
        (now, mediaIds) => {
          album.update(() => now)
          settle(mediaIds)
        },
      )
    } catch (failure) {
      const error = errorText(failure)
      // An answer lost on the way may hide photos that did go in: the album says.
      const inAlbum = new Set<string>()
      try {
        const now = await readAlbum(view.id)
        album.update(() => now)
        now.photos.forEach((photo) => inAlbum.add(photo.image.id))
        settle(inAlbum)
      } catch {
        // Not read: they stay, to be tried again.
      }
      done
        .filter((item) => !inAlbum.has(item.mediaId))
        .forEach((item) => change(item.upload, { status: 'failed', mediaId: item.mediaId, error }))
      setNotice(error)
    }
  }

  /** Adds the picked files in their order. HEIC photos are made JPEGs first, a few at a time. */
  async function pick(files: File[]) {
    if (files.length === 0) return
    if (!files.some(isHeic)) return add(files, room)
    const session = sessionGeneration()
    const problems: FileProblem[] = []
    let left = room
    let overflow = 0
    setNotice('')
    setPreparing(true)
    for (let from = 0; from < files.length; from += HEIC_BATCH) {
      if (left <= 0) {
        overflow += files.length - from
        break
      }
      const batch: File[] = []
      for (const file of files.slice(from, from + HEIC_BATCH)) {
        const read = isHeic(file) ? await readHeic(file) : file
        if (!alive.current || sessionGeneration() !== session) return
        if (read) batch.push(read)
        else problems.push({ key: 'broken', name: file.name })
      }
      const picked = pickPhotos(batch, left)
      problems.push(...picked.problems)
      overflow += picked.overflow
      left -= picked.accepted.length
      start(picked.accepted)
    }
    setPreparing(false)
    if (problems.length > 0 || overflow > 0) tell(problems, overflow)
  }

  function add(files: File[], room: number) {
    const { accepted, problems, overflow } = pickPhotos(files, room)
    tell(problems, overflow)
    start(accepted)
  }

  function tell(problems: FileProblem[], overflow: number) {
    setNotice(
      [
        ...problems.map((problem) =>
          t(`composer.errors.${problem.key}`, { name: problem.name, mb: LIMITS.uploadBytes / 1024 / 1024 }),
        ),
        ...(overflow > 0 ? [t('albums.errors.full', { count: ALBUM_LIMITS.photos })] : []),
      ].join(' '),
    )
  }

  function start(files: File[]) {
    const batch: Upload[] = files.map((file) => ({
      key: crypto.randomUUID(),
      file,
      url: URL.createObjectURL(file),
      status: 'uploading',
    }))
    if (batch.length === 0) return
    setUploads((all) => [...all, ...batch])
    void send(batch)
  }

  function retry(upload: Upload) {
    const again = { ...upload, status: 'uploading' as const, error: undefined }
    change(upload, again)
    void send([again])
  }

  function drop(upload: Upload) {
    URL.revokeObjectURL(upload.url)
    setUploads((all) => all.filter((item) => item.key !== upload.key))
  }

  /** A change to the album from its menus; a failure shows above the photos. */
  async function act(request: () => Promise<AlbumView | void>) {
    setNotice('')
    try {
      const now = await request()
      if (now) album.update(() => now)
    } catch (failure) {
      setNotice(errorText(failure))
    }
  }

  function menuFor(photo: AlbumPhoto): MenuItem[] {
    const items: MenuItem[] = []
    // The newest photo stands in until one is chosen: it can be chosen too, to stay.
    if (!view.coverChosen || view.cover?.id !== photo.image.id) {
      items.push({
        id: 'cover',
        label: t('albums.photo.makeCover'),
        icon: 'image',
        onSelect: () => void act(() => inOrder(() => updateAlbum(view.id, { coverMediaId: photo.image.id }))),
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
                  void pick([...(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
              <Button className={styles.create} disabled={room <= 0 || preparing} onClick={() => fileInput.current?.click()}>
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
                        <button type="button" className={own.small} onClick={() => retry(upload)}>
                          {t('albums.retryUpload')}
                        </button>
                        <button
                          type="button"
                          className={own.small}
                          aria-label={t('albums.dropUpload', { name: upload.file.name })}
                          onClick={() => drop(upload)}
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
                  onClick={() => setNotice('')}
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
              // Only what the dialog changed: photos added meanwhile may be newer than its answer.
              album.update((current) => ({
                ...current,
                title: now.title,
                description: now.description,
                updatedAt: now.updatedAt > current.updatedAt ? now.updatedAt : current.updatedAt,
              }))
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
              const photoId = captioning.image.id
              const now = await inOrder(() => setCaption(view.id, photoId, caption))
              album.update(() => now)
              setCaptioning(null)
            }}
          />
          <ConfirmDialog
            open={removing !== null}
            title={t('albums.photo.removeTitle')}
            confirmLabel={t('albums.photo.removeConfirm')}
            onCancel={() => setRemoving(null)}
            onConfirm={() => {
              const photo = removing
              setRemoving(null)
              if (!photo) return
              const at = view.photos.findIndex((item) => item.image.id === photo.image.id)
              // Gone from the grid at once; the album comes back with its new cover and count.
              album.update((now) => ({
                ...now,
                photos: now.photos.filter((item) => item.image.id !== photo.image.id),
                photoCount: now.photoCount - 1,
              }))
              void act(() =>
                inOrder(async () => {
                  try {
                    await removePhoto(view.id, photo.image.id)
                  } catch (failure) {
                    // Still in the album: back where it was.
                    album.update((now) =>
                      now.photos.some((item) => item.image.id === photo.image.id)
                        ? now
                        : {
                            ...now,
                            photos: [...now.photos.slice(0, at), photo, ...now.photos.slice(at)],
                            photoCount: now.photoCount + 1,
                          },
                    )
                    throw failure
                  }
                  // Without the album read again, the grid is still right; only the cover may wait.
                  return readAlbum(view.id).catch(() => undefined)
                }),
              )
            }}
          >
            <p>{t('albums.photo.removeBody')}</p>
          </ConfirmDialog>
        </>
      )}
    </main>
  )
}
