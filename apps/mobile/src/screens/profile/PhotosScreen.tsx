import { errorText } from '@pletyvo/api-client/api'
import { albumPath, photosPath, photoTotals } from '@pletyvo/core/albums'
import { formatDay } from '@pletyvo/core/time'
import { useResource } from '@pletyvo/core/useResource'
import { actorName } from '@pletyvo/core/views'
import type { AlbumList, Image, ProfileView, RecentPhoto } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { open } from '../../shell/open'
import { useColumns } from '../../theme/growth'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { Grid } from '../../ui/Grid'
import { LoadState } from '../../ui/LoadState'
import { NotThere } from '../../ui/NotThere'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { Tiles } from '../../ui/Tiles'
import { useGone } from '../../ui/useGone'
import { type PhotoAbout, viewPhotos } from '../posts/viewing'
import { AlbumSheet } from './AlbumSheet'
import { AlbumTile } from './AlbumTile'
import { BETWEEN, PhotoSquare, usePhotoColumns } from './PhotoSquare'
import { aboutPerson, PhotosOf } from './whose'

/** An album in the list, or all that is in their posts. */
type Entry = { to: string; title: string; detail: string; previews: Image[] }

/** A person's photos: their albums, those of their posts, and the newest of all. One's own without `username`. */
export function PhotosScreen({ username }: { username?: string }) {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const columns = useColumns(2)
  const who = encodeURIComponent(username ?? 'me')
  const profile = useResource<ProfileView>(`/profiles/${who}`)
  const list = useResource<AlbumList>(`/profiles/${who}/albums`)
  const [creating, setCreating] = useState(false)
  /** The album that was just made: its page opens once the sheet has gone. */
  const made = useRef<string | null>(null)

  // The page waits for both, so that it shows whole and not in pieces.
  const failed = [profile.loaded, list.loaded].find((loaded) => loaded.status === 'failed')
  const { gone, refresh } = useGone(failed?.error, () => Promise.all([profile.refreshOrThrow(), list.refreshOrThrow()]))
  if (gone) return <NotThere>{t('profile.notFound')}</NotThere>
  if (profile.loaded.status !== 'ready' || list.loaded.status !== 'ready') {
    return (
      <Screen refresh={refresh}>
        <LoadState
          failed={!!failed}
          message={failed && errorText(failed.error)}
          onRetry={() => {
            profile.retry()
            list.retry()
          }}
        />
      </Screen>
    )
  }

  const person = profile.loaded.data
  const albums = list.loaded.data
  const { fromPosts, recent, canCreate } = albums
  const totals = photoTotals(albums)
  const counted = (count: number, more: string) => `${t('albums.photos', { count })} · ${more}`
  const entries: Entry[] = albums.items.map((album) => ({
    to: albumPath(album.id),
    title: album.title,
    detail: counted(album.photoCount, t('albums.updated', { date: formatDay(album.updatedAt, i18n.resolvedLanguage ?? 'en') })),
    previews: album.previews,
  }))
  if (fromPosts.photoCount > 0) {
    entries.push({
      to: `${photosPath(username)}/posts`,
      title: t('albums.fromPosts.title'),
      detail: counted(fromPosts.photoCount, t('albums.fromPosts.gathered')),
      previews: fromPosts.previews,
    })
  }

  return (
    <>
      <PhotosOf name={actorName(person)} own={person.isOwner} />
      <Tiles
        items={entries}
        keyOf={({ to }) => to}
        draw={(entry) => <AlbumTile {...entry} mosaic />}
        columns={columns}
        gap={space[3]}
        above={
          <View style={styles.head}>
            {entries.length > 0 && (
              <Text size="small" tone="muted" style={styles.summary}>
                {t('albums.summary', {
                  photos: t('albums.photos', { count: totals.photos }),
                  albums: t('albums.inAlbums', { count: totals.albums }),
                })}
              </Text>
            )}
            {canCreate && (
              <Button icon="plus" onPress={() => setCreating(true)}>
                {t('albums.new')}
              </Button>
            )}
          </View>
        }
        empty={t(canCreate ? 'albums.emptyMine' : 'albums.empty')}
        below={recent.length > 0 && <Recent photos={recent} about={aboutPerson(person)} />}
        refresh={refresh}
      />
      <AlbumSheet
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={(album) => {
          made.current = album.id
        }}
        onClosed={() => {
          const { current: id } = made
          made.current = null
          if (id) open(albumPath(id))
        }}
      />
    </>
  )
}

/** The newest photos, whatever album or post they are in. */
function Recent({ photos, about }: { photos: RecentPhoto[]; about: PhotoAbout }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const columns = usePhotoColumns(3, 6)
  return (
    <View style={styles.recent}>
      <Text size="title" weight="bold" accessibilityRole="header">
        {t('albums.recent')}
      </Text>
      <Grid columns={columns} gap={BETWEEN}>
        {photos.map(({ image }, index) => (
          <PhotoSquare
            key={image.id}
            image={image}
            label={image.altText || t('albums.openPhoto', { n: index + 1, count: photos.length })}
            onPress={({ currentTarget }) =>
              viewPhotos({ photos: photos.map((each) => ({ ...each.image, caption: each.caption })), index, about, opener: currentTarget })
            }
          />
        ))}
      </Grid>
    </View>
  )
}

const useStyles = themed(() => ({
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space[3] },
  summary: { flexGrow: 1 },
  recent: { gap: space[3], paddingTop: space[3] },
}))
