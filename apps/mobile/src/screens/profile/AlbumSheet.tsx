import { errorText } from '@pletyvo/api-client/api'
import { ALBUM_LIMITS, createAlbum, updateAlbum } from '@pletyvo/core/albums'
import type { AlbumView } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TextInputInstance } from 'react-native'
import { Button } from '../../ui/Button'
import { Counted } from '../../ui/Counted'
import { Sheet } from '../../ui/Sheet'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'

type Props = {
  open: boolean
  /** The album to change; without one, the sheet makes a new one. */
  album?: AlbumView
  onClose: () => void
  /** The album as the server has it now. */
  onSaved: (album: AlbumView) => void
  /** Asked for in it, once it has gone: the question whether to delete the album can't stand over it. */
  onDelete?: () => void
  onClosed?: () => void
}

const length = (text: string) => [...text.trim()].length

/** The name and the description of an album: a new one's, or to change. */
export function AlbumSheet({ open, album, onClose, onSaved, onDelete, onClosed }: Props) {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const descriptionField = useRef<TextInputInstance>(null)
  // Each opening begins with the album as it is, or empty: what changes in it meanwhile leaves alone what one writes.
  const [begun, setBegun] = useState(false)
  if (open !== begun) {
    setBegun(open)
    if (open) {
      setTitle(album?.title ?? '')
      setDescription(album?.description ?? '')
      setError('')
    }
  }
  const [name, about] = [length(title), length(description)]
  const valid = name > 0 && name <= ALBUM_LIMITS.title && about <= ALBUM_LIMITS.description

  async function submit() {
    setBusy(true)
    setError('')
    try {
      onSaved(await (album ? updateAlbum(album.id, { title, description }) : createAlbum({ title, description })))
      onClose()
    } catch (failure) {
      setError(errorText(failure))
    }
    setBusy(false)
  }

  return (
    <Sheet
      title={t(album ? 'albums.dialog.editTitle' : 'albums.dialog.newTitle')}
      open={open}
      busy={busy}
      onClose={onClose}
      onClosed={() => {
        setDeleting(false)
        if (deleting) onDelete?.()
        onClosed?.()
      }}
      foot={
        <>
          {error !== '' && (
            <LiveText size="small" weight="strong" tone="like">
              {error}
            </LiveText>
          )}
          <Button busy={busy} disabled={!valid} onPress={() => void submit()}>
            {t(album ? 'albums.dialog.save' : 'albums.dialog.create')}
          </Button>
        </>
      }
    >
      <TextField
        label={t('albums.dialog.name')}
        aside={<Counted value={name} max={ALBUM_LIMITS.title} />}
        value={title}
        onChangeText={setTitle}
        invalid={name > ALBUM_LIMITS.title}
        editable={!busy}
        autoFocus
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => descriptionField.current?.focus()}
      />
      <TextField
        ref={descriptionField}
        label={t('albums.dialog.description')}
        aside={<Counted value={about} max={ALBUM_LIMITS.description} />}
        value={description}
        onChangeText={setDescription}
        invalid={about > ALBUM_LIMITS.description}
        multiline
        most={150}
        editable={!busy}
      />
      <Text size="small" tone="muted">
        {t('albums.dialog.audience')}
      </Text>
      {album && onDelete && (
        <Button
          variant="secondary"
          icon="trash"
          disabled={busy}
          onPress={() => {
            setDeleting(true)
            onClose()
          }}
        >
          {t('albums.dialog.delete')}
        </Button>
      )}
    </Sheet>
  )
}
