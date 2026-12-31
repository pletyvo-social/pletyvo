import { errorText } from '@pletyvo/api-client/api'
import { ALBUM_LIMITS } from '@pletyvo/core/albums'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui/Button'
import { Sheet } from '../../ui/Sheet'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'

type Props = {
  /** The caption to change; null for none. */
  caption: string | null
  open: boolean
  onClose: () => void
  /** Saves it; on a rejection the sheet stays, with the reason in it. */
  onSave: (caption: string) => Promise<void>
}

/** A photo's caption in an album, to write or change. */
export function CaptionSheet({ caption, open, onClose, onSave }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState(caption ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // What there is when it opens: what one writes stays while it is open.
  const [begun, setBegun] = useState(open)
  if (open !== begun) {
    setBegun(open)
    if (open) {
      setText(caption ?? '')
      setError('')
    }
  }
  const length = [...text.trim()].length
  const over = length > ALBUM_LIMITS.caption

  async function save() {
    setBusy(true)
    setError('')
    try {
      await onSave(text)
      onClose()
    } catch (failure) {
      setError(errorText(failure))
    }
    setBusy(false)
  }

  return (
    <Sheet
      title={t(caption ? 'albums.caption.editTitle' : 'albums.caption.addTitle')}
      open={open}
      busy={busy}
      onClose={onClose}
      foot={
        <>
          {error !== '' && (
            <LiveText size="small" weight="strong" tone="like">
              {error}
            </LiveText>
          )}
          <Button busy={busy} disabled={over} onPress={() => void save()}>
            {t('albums.caption.save')}
          </Button>
        </>
      }
    >
      <TextField
        label={t('albums.caption.label')}
        hint={t('albums.caption.hint')}
        aside={
          <Text size="tiny" weight={over ? 'strong' : 'regular'} tone={over ? 'like' : 'muted'} style={{ fontVariant: ['tabular-nums'] }}>
            {`${length} / ${ALBUM_LIMITS.caption}`}
          </Text>
        }
        value={text}
        onChangeText={setText}
        invalid={over}
        multiline
        most={150}
        editable={!busy}
        autoFocus
      />
    </Sheet>
  )
}
