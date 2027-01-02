import { errorText } from '@pletyvo/api-client/api'
import { usePaged } from '@pletyvo/core/usePaged'
import { useResource } from '@pletyvo/core/useResource'
import { actorName } from '@pletyvo/core/views'
import type { PostPhoto, ProfileView } from '@pletyvo/types'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { PressableInstance } from 'react-native'
import { space } from '../../theme/sizes'
import { Button } from '../../ui/Button'
import { LoadState } from '../../ui/LoadState'
import { NotThere } from '../../ui/NotThere'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { Tiles } from '../../ui/Tiles'
import { useGone } from '../../ui/useGone'
import { useLead } from '../../ui/useLead'
import { viewPhotos } from '../posts/viewing'
import { BETWEEN, PhotoSquare, usePhotoColumns } from './PhotoSquare'
import { aboutPerson, PhotosOf } from './whose'

/** Posts read per page; each has up to ten pictures. */
const POSTS_PER_PAGE = 10

/** A picture in a post: the same picture may be in more than one. */
const keyOf = (photo: PostPhoto) => `${photo.postId}:${photo.image.id}`

/** The pictures of a person's own posts on their wall, newest first. They gather themselves, so nobody changes them here. One's own without `username`. */
export function PostPhotosScreen({ username }: { username?: string }) {
  const { t } = useTranslation()
  const columns = usePhotoColumns(3, 4)
  const who = encodeURIComponent(username ?? 'me')
  const profile = useResource<ProfileView>(`/profiles/${who}`)
  const photos = usePaged<PostPhoto>(`/profiles/${who}/photos`, POSTS_PER_PAGE, keyOf)
  const { items, more } = photos

  const lead = useLead()
  const squares = useRef(new Map<string, PressableInstance>())
  /** How many there were when more were asked for: the button goes far down then, or away. */
  const asked = useRef<number | null>(null)
  useEffect(() => {
    if (more === 'loading' || asked.current === null) return
    const next = items[asked.current]
    asked.current = null
    if (next) lead(() => squares.current.get(keyOf(next)))
  }, [more, items, lead])

  const failure = profile.loaded.status === 'failed' ? profile.loaded.error : photos.status === 'failed' ? photos.error : undefined
  const { gone, refresh } = useGone(failure, () => Promise.all([profile.refreshOrThrow(), photos.refreshOrThrow()]))
  if (gone) return <NotThere>{t('profile.notFound')}</NotThere>
  if (profile.loaded.status !== 'ready' || photos.status !== 'ready') {
    return (
      <Screen refresh={refresh}>
        <LoadState
          failed={failure !== undefined}
          message={failure === undefined ? undefined : errorText(failure)}
          onRetry={() => {
            profile.retry()
            photos.retry()
          }}
        />
      </Screen>
    )
  }

  const person = profile.loaded.data
  const images = items.map(({ image }) => image)
  return (
    <>
      <PhotosOf name={actorName(person)} own={person.isOwner} />
      <Tiles
        items={items}
        keyOf={keyOf}
        draw={(photo, index) => (
          <PhotoSquare
            ref={(square) => void (square ? squares.current.set(keyOf(photo), square) : squares.current.delete(keyOf(photo)))}
            image={photo.image}
            label={photo.image.altText || t('albums.openPhoto', { n: index + 1, count: images.length })}
            onPress={({ currentTarget }) => viewPhotos({ photos: images, index, about: aboutPerson(person), opener: currentTarget })}
          />
        )}
        columns={columns}
        gap={BETWEEN}
        above={
          <>
            <Text size="heading" weight="bold" accessibilityRole="header">
              {t('albums.fromPosts.title')}
            </Text>
            <Text size="small" tone="muted">
              {t(person.isOwner ? 'albums.fromPosts.aboutMine' : 'albums.fromPosts.about')}
            </Text>
          </>
        }
        empty={t('albums.fromPosts.empty')}
        below={
          more !== 'done' && (
            <Button
              variant="secondary"
              busy={more === 'loading'}
              onPress={() => {
                asked.current = items.length
                photos.loadMore()
              }}
              style={{ alignSelf: 'center', marginTop: space[3] }}
            >
              {t(more === 'failed' ? 'app.retry' : 'albums.more')}
            </Button>
          )
        }
        refresh={refresh}
      />
    </>
  )
}
