import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Avatar } from '../../components/Avatar'
import { Button } from '../../components/Button'
import { TextField } from '../../components/TextField'
import { api } from '../../lib/api'
import { openConversation } from '../../lib/messages/api'
import { recipientOf } from '../../lib/messages/format'
import { initialOf, useMyProfile } from '../../lib/myProfile'
import { actorName, avatarOf, type FriendView, type Page, serverOf } from '../../lib/views'
import { isNotFederated, messagingErrorText } from './errors'
import styles from './Messages.module.css'

/** Wait this long after the last keystroke before looking friends up. */
const SEARCH_DELAY = 300

/** "New conversation": to a friend found by name, or to anyone by address. */
export function NewConversationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const [typed, setTyped] = useState('')
  const [friends, setFriends] = useState<FriendView[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ error: unknown; remote: boolean } | null>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      setTyped('')
      setError(null)
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  useEffect(() => {
    if (!open) return
    let live = true
    const query = typed.trim().replace(/^@/, '')
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ limit: '8' })
      if (query && !query.includes('@')) params.set('query', query)
      api<Page<FriendView>>(`/friends?${params}`).then(
        (page) => live && setFriends(page.items),
        () => live && setFriends([]),
      )
    }, SEARCH_DELAY)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [typed, open])

  const write = (handle: string) => {
    setBusy(handle)
    setError(null)
    openConversation(handle)
      .then((conversation) => {
        onClose()
        void navigate(`/messages/${conversation.id}`)
      })
      .catch((cause: unknown) => setError({ error: cause, remote: handle.includes('@') && serverOf(handle) !== serverOf(profile.handle) }))
      .finally(() => setBusy(null))
  }

  const address = recipientOf(typed)

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        className={styles.dialogBox}
        onSubmit={(e) => {
          e.preventDefault()
          if (address) write(address)
        }}
      >
        <h2 id={titleId} className={styles.dialogTitle}>
          {t('messages.new.title')}
        </h2>
        <TextField
          label={t('messages.new.to')}
          hint={t('messages.new.toHint')}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          onChange={(e) => setTyped(e.target.value)}
        />
        {friends.length > 0 && (
          <ul className={styles.people} aria-label={t('messages.new.friends')}>
            {friends.map(({ actor }) => {
              const avatar = avatarOf(actor)
              const name = actorName(actor)
              return (
                <li key={actor.id}>
                  <button type="button" className={styles.person} disabled={busy !== null} onClick={() => actor.handle && write(actor.handle)}>
                    <Avatar initial={initialOf(name)} color={avatar.color} src={avatar.src} size={36} banned={avatar.banned} />
                    <span className={styles.personText}>
                      <b>{name}</b>
                      <span>{actor.handle}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {messagingErrorText(error.error, { remote: error.remote })}{' '}
            {isNotFederated(error.error) && <Link to="/me/edit">{t('messages.errors.privacyLink')}</Link>}
          </p>
        )}
        <div className={styles.dialogButtons}>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={!address || busy !== null}>
            {busy ? t('messages.new.opening') : address ? t('messages.new.writeTo', { address }) : t('messages.new.write')}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
