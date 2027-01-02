import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { usePicturePick } from '@pletyvo/core/usePicturePick'
import type { GroupProfile } from '@pletyvo/e2ee'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/Button'
import { TextField } from '../../components/TextField'
import { browserFiles } from '../../lib/draftImages'
import { PICTURE_ACCEPT } from '../../lib/heic'
import { groupPicture } from '../../lib/messages/groupPicture'
import { ChatDialog } from './ChatDialog'
import { GroupAvatar } from './GroupAvatar'
import styles from './Messages.module.css'

/** Longest name of a group: it stays on one line of the list. */
const NAME_MAX = 80

type Props = {
  /** The name and picture there are; null for a new group, or where this device can't tell them. */
  current: GroupProfile | null
  /** The group's id, for its colour; none for a new one. */
  id?: string
  onSave: (profile: GroupProfile) => Promise<void>
  onClose: () => void
}

/** A group's name and picture: of a new one, or changed by its owner. */
export function GroupFormDialog({ open, ...form }: Props & { open: boolean }) {
  const { t } = useTranslation()
  return (
    <ChatDialog open={open} title={t(form.id ? 'groupChats.form.editTitle' : 'groupChats.form.createTitle')} onClose={form.onClose} holds>
      <Form {...form} />
    </ChatDialog>
  )
}

function Form({ current, id, onSave, onClose }: Props) {
  const { t } = useTranslation()
  const [name, setName] = useState(current?.name ?? '')
  const [avatar, setAvatar] = useState(current?.avatar ?? null)
  const [badPicture, setBadPicture] = useState(false)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const heic = usePicturePick<'avatar'>(browserFiles)
  const input = useRef<HTMLInputElement>(null)
  const busy = reading || heic.reading || saving

  async function take(file: File | null) {
    setReading(true)
    const picture = file && (await groupPicture(file))
    setReading(false)
    setBadPicture(!picture)
    if (picture) setAvatar(picture)
  }

  async function save() {
    if (!name.trim() || busy) return
    if (current && current.name === name.trim() && current.avatar === avatar) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSave({ name: name.trim(), avatar })
      onClose()
    } catch (failure) {
      setError(failure)
      setSaving(false)
    }
  }

  return (
    <form
      className={styles.groupForm}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className={styles.groupPicture}>
        <GroupAvatar id={id} profile={{ name, avatar }} size={72} />
        <div className={styles.bannerButtons}>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => input.current?.click()}>
            {t(avatar ? 'groupChats.form.otherPicture' : 'groupChats.form.picture')}
          </Button>
          {avatar && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setAvatar(null)}>
              {t('groupChats.form.noPicture')}
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          hidden
          accept={PICTURE_ACCEPT}
          onChange={(e) => {
            const file = e.target.files?.[0]
            setBadPicture(false)
            // An iPhone's HEIC photo becomes a JPEG first.
            if (file) heic.read('avatar', file, (ready) => void take(ready))
            e.target.value = ''
          }}
        />
      </div>
      {badPicture && (
        <p className={styles.error} role="alert">
          {t('groupChats.form.badPicture')}
        </p>
      )}
      <TextField
        label={t('groupChats.form.name')}
        placeholder={t('groupChats.form.namePlaceholder')}
        hint={t('groupChats.form.hint')}
        value={name}
        maxLength={NAME_MAX}
        autoComplete="off"
        // A new group needs a name; of one there is, the picture may be all that changes.
        data-focus-first={id ? undefined : ''}
        onChange={(e) => setName(e.target.value)}
      />
      {error !== null && (
        <p className={styles.error} role="alert">
          {messagingErrorText(error)}
        </p>
      )}
      <div className={styles.dialogButtons}>
        <Button variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={!name.trim() || busy}>
          {id ? t(saving ? 'groupChats.form.saving' : 'groupChats.form.save') : t(saving ? 'groupChats.form.creating' : 'groupChats.form.create')}
        </Button>
      </div>
    </form>
  )
}
