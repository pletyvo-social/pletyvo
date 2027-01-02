import { useFriendLookup, whyNotFound } from '@pletyvo/core/friendLookup'
import { FRIEND_MESSAGE_MAX } from '@pletyvo/core/friends'
import { actorName, serverOf } from '@pletyvo/core/views'
import type { FriendView } from '@pletyvo/types'
import { type FormEvent, type ReactNode, useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ActorAvatar } from './ActorAvatar'
import { Button } from './Button'
import { Icon } from './Icon'
import { TextAreaField } from './TextAreaField'
import styles from './AddFriendDialog.module.css'

type Props = {
  open: boolean
  /** The user's own handle: for the example and the server of a bare name. */
  ownHandle: string
  onClose: () => void
  /** A request sent or accepted from the dialog. */
  onChanged: (result: FriendView) => void
}

/**
 * Asks someone to be friends: their address first, then their card, so the
 * user sees whom the request goes to before sending it. A dialog on wide
 * screens, a sheet from the bottom on phones.
 */
export function AddFriendDialog({ open, ownHandle, onClose, onChanged }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const introId = useId()
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const { typed: address, type, lookup, names, again, message, write, busy, error: sendError, send, accept, reset } = useFriendLookup(
    ownHandle,
    onChanged,
  )
  const ownServer = serverOf(ownHandle) ?? ''

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // showModal() would focus the Close button, but the address is what the user types first.
      inputRef.current?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  /** Closes, and starts afresh next time. */
  function close() {
    reset()
    onClose()
  }

  // The server of the person found: a request to someone elsewhere goes there.
  const theirServer = lookup.status === 'found' ? serverOf(lookup.person.actor.handle) : undefined

  function submit(e: FormEvent) {
    e.preventDefault()
    void send()
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={introId}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> itself.
        if (e.target === e.currentTarget) close()
      }}
    >
      {open && (
        <div className={styles.box}>
          <div className={styles.head}>
            <h2 id={titleId} className={styles.title}>
              {t('friends.addTitle')}
            </h2>
            <button type="button" className={styles.iconButton} aria-label={t('friends.close')} onClick={close}>
              <Icon name="close" size={20} />
            </button>
          </div>
          <p id={introId} className={styles.intro}>
            {t('friends.addIntro')}
          </p>

          <div className={styles.search}>
            <Icon name="search" size={18} />
            <label htmlFor={inputId} className="visually-hidden">
              {t('friends.addTitle')}
            </label>
            <input
              ref={inputRef}
              id={inputId}
              type="text"
              inputMode="email"
              value={address}
              onChange={(e) => type(e.target.value)}
              placeholder={t('friends.addressPlaceholder')}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={`${inputId}-state`}
            />
            {address && (
              <button
                type="button"
                className={styles.iconButton}
                aria-label={t('friends.clear')}
                onClick={() => {
                  type('')
                  // This button goes away with the address, so focus would be lost.
                  inputRef.current?.focus()
                }}
              >
                <Icon name="close" size={18} />
              </button>
            )}
          </div>

          {/* One box for every state, so the dialog doesn't jump as they change. */}
          <div id={`${inputId}-state`} aria-live="polite" className={styles.state}>
            {lookup.status === 'idle' && <p className={styles.hint}>{t('friends.lookupHint')}</p>}
            {lookup.status === 'invalid' && (
              <Notice icon="alert" tone="warn">
                {t('friends.lookup.format', { server: ownServer })}
              </Notice>
            )}
            {lookup.status === 'searching' && <Notice icon="clock">{t('friends.lookup.searching')}</Notice>}
            {lookup.status === 'failed' && (
              <FailedLookup error={lookup.error} parts={names} onRetry={again} />
            )}
            {lookup.status === 'found' && (
              <form className={styles.person} onSubmit={submit}>
                <div className={styles.personHead}>
                  <ActorAvatar actor={lookup.person.actor} size={48} />
                  <div className={styles.personInfo}>
                    <span className={styles.personName}>{actorName(lookup.person.actor)}</span>
                    <span className={styles.muted}>{lookup.person.actor.handle}</span>
                    {lookup.person.summary && <span className={styles.summary}>{lookup.person.summary}</span>}
                    {lookup.person.mutualFriends > 0 && (
                      <span className={styles.muted}>
                        {t('friends.mutual', { count: lookup.person.mutualFriends })}
                      </span>
                    )}
                  </div>
                  <div className={styles.personAction}>
                    {lookup.person.friendship === 'none' && (
                      <Button type="submit" disabled={busy}>
                        {t('friends.send')}
                      </Button>
                    )}
                    {lookup.person.friendship === 'incoming' && (
                      <Button disabled={busy} onClick={() => void accept()}>
                        {t('friends.accept')}
                      </Button>
                    )}
                    {lookup.person.friendship === 'requested' && (
                      <span className={styles.done}>
                        <Icon name="clock" size={18} />
                        {t('friends.requested')}
                      </span>
                    )}
                    {lookup.person.friendship === 'friends' && (
                      <span className={styles.done}>
                        <Icon name="check" size={18} />
                        {t('friends.areFriends')}
                      </span>
                    )}
                  </div>
                </div>
                {lookup.person.friendship === 'none' && (
                  <TextAreaField
                    label={t('friends.messageLabel')}
                    placeholder={t('friends.messagePlaceholder')}
                    value={message}
                    maxLength={FRIEND_MESSAGE_MAX}
                    rows={2}
                    // The note was taken on Send: anything typed while it goes would be lost.
                    // Read-only rather than disabled, so focus stays here and the text stays readable.
                    readOnly={busy}
                    onChange={(e) => write(e.target.value)}
                    aside={
                      // Hidden from screen readers: inside the live box it would be read out on every keystroke.
                      <span className={styles.muted} aria-hidden="true">
                        {t('friends.messageCount', { count: message.length, max: FRIEND_MESSAGE_MAX })}
                      </span>
                    }
                  />
                )}
                {lookup.person.message && lookup.person.friendship !== 'none' && (
                  <p className={styles.message}>{lookup.person.message}</p>
                )}
                {/* Their server has it now; the answer comes from there, and may take a while. */}
                {lookup.person.friendship === 'requested' && theirServer && theirServer !== ownServer && (
                  <p className={styles.hint}>
                    {t('friends.remoteSent', { server: theirServer, name: actorName(lookup.person.actor) })}
                  </p>
                )}
                {sendError && (
                  <p role="alert" className={styles.error}>
                    {sendError}
                  </p>
                )}
              </form>
            )}
          </div>
        </div>
      )}
    </dialog>
  )
}

/** Why a lookup found no one, and what to do about it. */
function FailedLookup({
  error,
  parts,
  onRetry,
}: {
  error: unknown
  parts: { name: string; server: string }
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const found = whyNotFound(error)
  if (found.why === 'self') return <Notice icon="me">{t('friends.lookup.self')}</Notice>
  if (found.why === 'notFound')
    return (
      <Notice icon="alert" tone="warn">
        {t('friends.lookup.notFound', parts)}
      </Notice>
    )
  if (found.why === 'said')
    return (
      <Notice icon="alert" tone="warn">
        {found.words}
      </Notice>
    )
  return (
    <Notice icon="alert" tone="warn" action={<Button size="sm" variant="secondary" onClick={onRetry}>{t('app.retry')}</Button>}>
      {found.words ?? t('friends.lookup.noAnswer')}
    </Notice>
  )
}

function Notice({
  icon,
  tone,
  action,
  children,
}: {
  icon: 'alert' | 'clock' | 'me'
  tone?: 'warn'
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className={[styles.notice, tone === 'warn' && styles.warn].filter(Boolean).join(' ')}>
      <Icon name={icon} size={18} />
      <p>{children}</p>
      {action}
    </div>
  )
}
