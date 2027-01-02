import { errorText } from '@pletyvo/api-client/api'
import { deleteAlbum } from '@pletyvo/core/albums'
import { formatDay } from '@pletyvo/core/time'
import { type AlbumUpload, useAlbum } from '@pletyvo/core/useAlbum'
import { actorName, avatarColorOf } from '@pletyvo/core/views'
import { initialOf } from '@pletyvo/core/myProfile'
import type { AlbumPhoto, AlbumView } from '@pletyvo/types'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type PressableInstance, View } from 'react-native'
import { phoneFiles } from '../../device/draftFiles'
import { useLeave } from '../../shell/useLeave'
import { useUnsaved } from '../../shell/useUnsaved'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ask, tell } from '../../ui/ask'
import { Button } from '../../ui/Button'
import { LoadState } from '../../ui/LoadState'
import { Menu, type MenuItem } from '../../ui/Menu'
import { NotThere } from '../../ui/NotThere'
import { tellReader } from '../../ui/reader'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { Tiles } from '../../ui/Tiles'
import { Toast } from '../../ui/Toast'
import { useAbout } from '../../ui/useAbout'
import { useAttach } from '../../ui/useAttach'
import { useGone } from '../../ui/useGone'
import { useLead } from '../../ui/useLead'
import { CaptionSheet } from '../posts/CaptionSheet'
import { type PhotoAbout, viewPhotos } from '../posts/viewing'
import { AlbumSheet } from './AlbumSheet'
import { PhotoTile, UploadTile } from './AlbumTiles'
import { BETWEEN, usePhotoColumns } from './PhotoSquare'
import { PhotosOf } from './whose'

/** An album with its photos, and in one's own what one does with them. */
export function AlbumScreen({ id }: { id: string }) {
  const { t } = useTranslation()
  const album = useAlbum(id, phoneFiles)
  const { loaded } = album
  const { gone, refresh } = useGone(loaded.status === 'failed' && loaded.error, album.refreshOrThrow)
  if (gone) return <NotThere>{t('albums.notFound')}</NotThere>
  if (loaded.status !== 'ready') {
    return (
      <Screen refresh={refresh}>
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={album.retry}
        />
      </Screen>
    )
  }
  return <Album id={id} view={loaded.data} album={album} refresh={refresh} />
}

type Tile = { key: string; photo?: AlbumPhoto; upload?: AlbumUpload }
type Props = { id: string; view: AlbumView; album: ReturnType<typeof useAlbum>; refresh: () => Promise<void> }

function Album({ id, view, album, refresh }: Props) {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const columns = usePhotoColumns(3, 4)
  const { photos, photoCount, isOwner } = view
  const { uploads, room, notice } = album
  const { attach, waiting, menu: whereFrom } = useAttach({ label: t('albums.addPhotos'), max: room, videos: false, onFiles: album.pick })
  const preparing = waiting || album.preparing

  const letGo = useUnsaved(preparing || uploads.length > 0, 'adding')
  const leave = useLeave()
  const lead = useLead()
  const adding = useRef<PressableInstance>(null)
  const squares = useRef(new Map<string, PressableInstance>())

  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const pressed = useAbout<{ photo: AlbumPhoto; n: number }>()
  const captioned = useAbout<AlbumPhoto>()
  const stuck = useAbout<AlbumUpload>()

  // What is added comes without a press: a screen reader hears how many there are now.
  const had = useRef(photoCount)
  useEffect(() => {
    if (photoCount > had.current) tellReader(t('albums.photos', { count: photoCount }))
    had.current = photoCount
  }, [photoCount, t])

  const isCover = (photo: AlbumPhoto) => photo.image.id === view.cover?.id
  const owner = actorName(view.owner)
  const about: PhotoAbout = { name: owner, detail: view.title, avatar: { initial: initialOf(owner), color: avatarColorOf(view.owner.handle) } }
  const tiles: Tile[] = [...photos.map((photo) => ({ key: photo.image.id, photo })), ...uploads.map((upload) => ({ key: upload.key, upload }))]

  /** The photo goes at once, and what one was at with it: a screen reader goes on from the next one. */
  async function remove(photo: AlbumPhoto) {
    const question = { title: t('albums.photo.removeTitle'), body: t('albums.photo.removeBody') }
    if (!(await ask({ ...question, confirm: t('albums.photo.removeConfirm') }))) return
    const at = photos.indexOf(photo)
    const next = photos[at + 1] ?? photos[at - 1]
    album.remove(photo)
    lead(() => (next && squares.current.get(next.image.id)) ?? adding.current)
  }

  async function deleteIt() {
    const question = { title: t('albums.dialog.deleteTitle', { title: view.title }), body: t('albums.dialog.deleteBody', { count: photoCount }) }
    if (!(await ask({ ...question, confirm: t('albums.dialog.deleteConfirm') }))) return
    setDeleting(true)
    try {
      await deleteAlbum(id)
    } catch (error) {
      setDeleting(false)
      void tell(errorText(error))
      return
    }
    letGo()
    leave()
  }

  const { about: chosen } = pressed
  const withPhoto: MenuItem[] = chosen
    ? [
        ...(view.coverChosen && isCover(chosen.photo)
          ? []
          : [{ id: 'cover', label: t('albums.photo.makeCover'), icon: 'image' as const, onSelect: () => album.makeCover(chosen.photo) }]),
        {
          id: 'caption',
          label: t(chosen.photo.caption ? 'albums.photo.editCaption' : 'albums.photo.addCaption'),
          icon: 'pencil',
          onSelect: () => captioned.openFor(chosen.photo),
        },
        { id: 'remove', label: t('albums.photo.remove'), icon: 'trash', onSelect: () => void remove(chosen.photo) },
      ]
    : []

  const { about: failed } = stuck
  const allFailed = uploads.filter(({ status }) => status === 'failed')
  const withFailed: MenuItem[] = failed
    ? [
        { id: 'again', label: t('albums.retryUpload'), icon: 'again', onSelect: () => album.again(failed) },
        // A lost connection stops all of them.
        ...(allFailed.length > 1
          ? [{ id: 'all', label: t('phone.retryAll'), icon: 'again' as const, onSelect: () => allFailed.forEach(album.again) }]
          : []),
        {
          id: 'drop',
          label: t('albums.dropUpload', { name: failed.file.name }),
          icon: 'trash',
          onSelect: () => {
            album.drop(failed)
            lead(() => adding.current)
          },
        },
      ]
    : []

  return (
    <View style={styles.page}>
      <PhotosOf name={owner} own={isOwner} />
      <Tiles
        items={tiles}
        keyOf={({ key }) => key}
        draw={({ key, photo, upload }, index) =>
          photo ? (
            <PhotoTile
              ref={(square) => void (square ? squares.current.set(key, square) : squares.current.delete(key))}
              photo={photo}
              n={index + 1}
              count={photos.length}
              cover={photoCount > 1 && isCover(photo)}
              onOpen={({ currentTarget }) =>
                viewPhotos({ photos: photos.map(({ image, caption }) => ({ ...image, caption })), index, about, opener: currentTarget })
              }
              onMenu={isOwner ? () => pressed.openFor({ photo, n: index + 1 }) : undefined}
            />
          ) : (
            <UploadTile upload={upload!} onMenu={() => stuck.openFor(upload!)} />
          )
        }
        columns={columns}
        gap={BETWEEN}
        above={
          <>
            <View style={styles.words}>
              <Text size="heading" weight="bold" accessibilityRole="header">
                {view.title}
              </Text>
              {view.description && <Text selectable>{view.description}</Text>}
              <Text size="small" tone="muted">
                {`${t('albums.photos', { count: photoCount })} · ${t('albums.updated', { date: formatDay(view.updatedAt, i18n.resolvedLanguage ?? 'en') })}`}
              </Text>
            </View>
            {isOwner && (
              <View style={styles.buttons}>
                <Button ref={adding} icon="plus" disabled={room === 0 || preparing || deleting} onPress={attach}>
                  {t(preparing ? 'composer.preparing' : 'albums.addPhotos')}
                </Button>
                <Button variant="secondary" busy={deleting} onPress={() => setEditing(true)}>
                  {t('albums.edit')}
                </Button>
              </View>
            )}
          </>
        }
        empty={t(isOwner ? 'albums.emptyAlbumMine' : 'albums.emptyAlbum')}
        refresh={refresh}
      />
      {notice !== '' && (
        <Toast
          onClose={() => {
            album.quiet()
            lead(() => adding.current)
          }}
        >
          {notice}
        </Toast>
      )}
      {whereFrom}
      <Menu label={t('albums.photo.menu', { n: chosen?.n })} items={withPhoto} open={pressed.open} onOpenChange={pressed.setOpen} />
      <Menu
        label={`${t('albums.uploadFailed')}: ${failed?.file.name}`}
        items={withFailed}
        open={stuck.open}
        onOpenChange={stuck.setOpen}
        top={() => failed?.error && <Text>{failed.error}</Text>}
      />
      <CaptionSheet
        caption={captioned.about?.caption ?? null}
        open={captioned.open}
        onClose={() => captioned.setOpen(false)}
        onSave={(words) => album.caption(captioned.about!, words)}
      />
      <AlbumSheet open={editing} album={view} onClose={() => setEditing(false)} onSaved={album.edited} onDelete={() => void deleteIt()} />
    </View>
  )
}

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  words: { gap: space[1] },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
}))
