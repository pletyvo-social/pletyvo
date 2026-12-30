import { ApiError, errorText } from '@pletyvo/api-client/api'
import { albumPath, photosPath, photoTotals } from '@pletyvo/core/albums'
import { initialOf } from '@pletyvo/core/myProfile'
import { formatDay } from '@pletyvo/core/time'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, avatarColorOf, personPath } from '@pletyvo/core/views'
import type { AlbumList, ProfileView } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { AlbumCard } from '../components/AlbumCard'
import { AlbumDialog } from '../components/AlbumDialog'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { type PhotoAbout, PhotoViewer, type PhotoViewing } from '../components/PhotoViewer'
import page from './Page.module.css'
import styles from './PhotosPage.module.css'

/** A person's photos: their albums, «from posts» and the newest photos. `/me/photos`, `/u/:username/photos`. */
export function PhotosPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { username } = useParams()
  const who = encodeURIComponent(username ?? 'me')
  const profile = useResource<ProfileView>(`/profiles/${who}`)
  const list = useResource<AlbumList>(`/profiles/${who}/albums`)
  const [creating, setCreating] = useState(false)
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)

  // The page waits for both, so it shows whole rather than in pieces.
  const failed = [profile.loaded, list.loaded].find((loaded) => loaded.status === 'failed')
  if (failed?.status === 'failed' && failed.error instanceof ApiError && failed.error.status === 404) {
    return (
      <Card>
        <p>{t('profile.notFound')}</p>
      </Card>
    )
  }
  if (profile.loaded.status !== 'ready' || list.loaded.status !== 'ready') {
    return (
      <LoadState
        failed={!!failed}
        message={failed?.status === 'failed' ? errorText(failed.error) : undefined}
        onRetry={() => {
          profile.retry()
          list.retry()
        }}
      />
    )
  }

  const person = profile.loaded.data
  const albums = list.loaded.data
  const name = actorName(person)
  const base = photosPath(username)
  const totals = photoTotals(albums)
  const locale = i18n.resolvedLanguage ?? 'en'
  const empty = albums.items.length === 0 && albums.fromPosts.photoCount === 0
  const about: PhotoAbout = {
    name,
    detail: person.handle,
    avatar: {
      initial: initialOf(name),
      color: avatarColorOf(person.handle),
      src: person.appearance.avatar?.smallUrl,
    },
  }

  return (
    <main className={page.stack}>
      <div className={styles.heading}>
        <Link to={username ? personPath(username) : '/me'} className={styles.back}>
          <Icon name="chevronLeft" size={16} />
          {name}
        </Link>
        <div className={styles.titleRow}>
          <div className={styles.titles}>
            <h1 className={styles.title}>{t('albums.title')}</h1>
            {!empty && (
              <p className={styles.summary}>
                {t('albums.summary', {
                photos: t('albums.photos', { count: totals.photos }),
                  albums: t('albums.inAlbums', { count: totals.albums }),
                })}
              </p>
            )}
          </div>
          {albums.canCreate && (
            <Button onClick={() => setCreating(true)} className={styles.create}>
              <Icon name="plus" size={18} />
              {t('albums.new')}
            </Button>
          )}
        </div>
      </div>

      {empty ? (
        <Card>
          <p className={page.mutedText}>{albums.canCreate ? t('albums.emptyMine') : t('albums.empty')}</p>
        </Card>
      ) : (
        <section className={styles.albums} aria-label={t('albums.listLabel')}>
          {albums.items.map((album) => (
            <AlbumCard
              key={album.id}
              to={albumPath(album.id)}
              title={album.title}
              detail={`${t('albums.photos', { count: album.photoCount })} · ${t('albums.updated', {
                date: formatDay(album.updatedAt, locale),
              })}`}
              previews={album.previews}
              mosaic
            />
          ))}
          {albums.fromPosts.photoCount > 0 && (
            <AlbumCard
              to={`${base}/posts`}
              title={t('albums.fromPosts.title')}
              detail={`${t('albums.photos', { count: albums.fromPosts.photoCount })} · ${t('albums.fromPosts.gathered')}`}
              previews={albums.fromPosts.previews}
              mosaic
            />
          )}
        </section>
      )}

      {albums.recent.length > 0 && (
        <section className={styles.recent} aria-labelledby="photos-recent">
          <h2 id="photos-recent" className={styles.recentTitle}>
            {t('albums.recent')}
          </h2>
          <ul className={styles.recentGrid}>
            {albums.recent.map((photo, n) => (
              <li key={photo.image.id}>
                <button
                  type="button"
                  className={styles.tile}
                  aria-haspopup="dialog"
                  aria-label={photo.image.altText || t('albums.openPhoto', { n: n + 1, count: albums.recent.length })}
                  onClick={() =>
                    setViewing({
                      photos: albums.recent.map((item) => ({ ...item.image, caption: item.caption })),
                      index: n,
                      about,
                    })
                  }
                >
                  <img src={photo.image.smallUrl} alt="" className={styles.tileImage} loading="lazy" decoding="async" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <PhotoViewer viewing={viewing} onChange={setViewing} />
      {albums.canCreate && (
        <AlbumDialog
          open={creating}
          onClose={() => setCreating(false)}
          onSaved={(album) => {
            setCreating(false)
            navigate(albumPath(album.id))
          }}
        />
      )}
    </main>
  )
}
