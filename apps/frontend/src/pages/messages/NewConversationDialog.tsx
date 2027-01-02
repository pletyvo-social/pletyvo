import { openConversation } from '@pletyvo/core/messages/api'
import { isNotFederated, messagingErrorText } from '@pletyvo/core/messages/errors'
import { recipientOf } from '@pletyvo/core/messages/format'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { usePaged } from '@pletyvo/core/usePaged'
import { useSettled } from '@pletyvo/core/useSettled'
import { actorName, serverOf } from '@pletyvo/core/views'
import type { FriendView } from '@pletyvo/types'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { TextField } from '../../components/TextField'
import styles from './Messages.module.css'

/** Wait this long after the last keystroke before looking friends up. */
const SEARCH_DELAY = 300
/** Friends offered at once. */
const OFFERED = 8

/** Friends of the name typed; any while nothing is, or an address. */
function friendsPath(typed: string) {
  const query = typed.trim().replace(/^@/, '')
  return query && !query.includes('@') ? `/friends?${new URLSearchParams({ query })}` : '/friends'
}

/** "New conversation": to a friend found by name, or to anyone by address. */
export function NewConversationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const [typed, setTyped] = useState('')
  // Those found before stay until others are, also while the dialog is closed.
  const { items: friends } = usePaged<FriendView>(
    useSettled(open ? friendsPath(typed) : null, SEARCH_DELAY),
    OFFERED,
    (friend) => friend.actor.id,
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ error: unknown; remote: boolean; typedServer?: string } | null>(null)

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

  const write = (handle: string, typedByHand = false) => {
    setBusy(handle)
    setError(null)
    openConversation(handle)
      .then((conversation) => {
        onClose()
        void navigate(`/messages/${conversation.id}`)
      })
      .catch((cause: unknown) =>
        setError({
          error: cause,
          remote: handle.includes('@') && serverOf(handle) !== serverOf(profile.handle),
          typedServer: typedByHand ? serverOf(handle) : undefined,
        }),
      )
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
        // With an address typed, a tap beside may only be meant to close the keyboard.
        if (e.target === e.currentTarget && !typed.trim()) onClose()
      }}
    >
      <form
        className={styles.dialogBox}
        onSubmit={(e) => {
          e.preventDefault()
          if (address) write(address, true)
        }}
      >
        <h2 id={titleId} className={styles.dialogTitle}>
          {t('messages.new.title')}
        </h2>
        <TextField
          label={t('messages.new.to')}
          hint={t('messages.new.toHint')}
          value={typed}
          // A phone's keyboard would put real words in place of parts of an address.
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={200}
          onChange={(e) => setTyped(e.target.value)}
        />
        {friends.length > 0 && (
          <ul className={styles.people} aria-label={t('messages.new.friends')}>
            {friends.map(({ actor }) => {
              const name = actorName(actor)
              return (
                <li key={actor.id}>
                  <button type="button" className={styles.person} disabled={busy !== null} onClick={() => actor.handle && write(actor.handle)}>
                    <ActorAvatar actor={actor} size={36} />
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
            {messagingErrorText(error.error, error)}{' '}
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
