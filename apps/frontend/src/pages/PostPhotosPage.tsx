import { ApiError, errorText } from '@pletyvo/api-client/api'
import { photosPath } from '@pletyvo/core/albums'
import { initialOf } from '@pletyvo/core/myProfile'
import { usePaged } from '@pletyvo/core/usePaged'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, avatarColorOf } from '@pletyvo/core/views'
import type { PostPhoto, ProfileView } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { PhotoViewer, type PhotoViewing } from '../components/PhotoViewer'
import page from './Page.module.css'
import styles from './PhotosPage.module.css'

/** Posts read per page; each has up to ten pictures. */
const POSTS_PER_PAGE = 10

/** A picture in a post: the same picture may be in more than one. */
const photoKey = (photo: PostPhoto) => `${photo.postId}:${photo.image.id}`

/**
 * «From posts»: the pictures of a person's own posts on their wall, newest
 * first. It gathers itself, so nobody changes it here.
 * `/me/photos/posts`, `/u/:username/photos/posts`.
 */
export function PostPhotosPage() {
  const { t } = useTranslation()
  const { username } = useParams()
  const who = encodeURIComponent(username ?? 'me')
  const profile = useResource<ProfileView>(`/profiles/${who}`)
  const photos = usePaged<PostPhoto>(`/profiles/${who}/photos`, POSTS_PER_PAGE, photoKey)
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)

  const failure = profile.loaded.status === 'failed' ? profile.loaded.error : photos.status === 'failed' ? photos.error : null
  if (failure instanceof ApiError && failure.status === 404) {
    return (
      <Card>
        <p>{t('profile.notFound')}</p>
      </Card>
    )
  }
  if (profile.loaded.status !== 'ready' || photos.status !== 'ready') {
    return (
      <LoadState
        failed={failure !== null}
        message={failure ? errorText(failure) : undefined}
        onRetry={() => {
          profile.retry()
          photos.retry()
        }}
      />
    )
  }

  const person = profile.loaded.data
  const name = actorName(person)
  const about = {
    name,
    detail: person.handle,
    avatar: {
      initial: initialOf(name),
      color: avatarColorOf(person.handle),
      src: person.appearance.avatar?.smallUrl,
    },
  }
  const images = photos.items.map((photo) => photo.image)

  return (
    <main className={page.stack}>
      <div className={styles.heading}>
        <Link to={photosPath(username)} className={styles.back}>
          <Icon name="chevronLeft" size={16} />
          {t('albums.backToPhotos', { name })}
        </Link>
        <div className={styles.titleRow}>
          <div className={styles.titles}>
            <h1 className={styles.title}>{t('albums.fromPosts.title')}</h1>
            <p className={styles.summary}>
              {person.isOwner ? t('albums.fromPosts.aboutMine') : t('albums.fromPosts.about')}
            </p>
          </div>
        </div>
      </div>

      {images.length === 0 ? (
        <Card>
          <p className={page.mutedText}>{t('albums.fromPosts.empty')}</p>
        </Card>
      ) : (
        <ul className={styles.grid} aria-label={t('albums.photosLabel')}>
          {photos.items.map((photo, n) => (
            <li key={photoKey(photo)}>
              <button
                type="button"
                className={styles.tile}
                aria-haspopup="dialog"
                aria-label={photo.image.altText || t('albums.openPhoto', { n: n + 1, count: images.length })}
                onClick={() => setViewing({ photos: images, index: n, about })}
              >
                <img src={photo.image.smallUrl} alt="" className={styles.tileImage} loading="lazy" decoding="async" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {photos.more !== 'done' && (
        <Button
          variant="secondary"
          className={styles.more}
          disabled={photos.more === 'loading'}
          onClick={photos.loadMore}
        >
          {photos.more === 'failed' ? t('app.retry') : t('albums.more')}
        </Button>
      )}

      <PhotoViewer viewing={viewing} onChange={setViewing} />
    </main>
  )
}
