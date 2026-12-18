import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, errorText } from '../lib/api'
import { acceptFriend, askFriend, FRIEND_MESSAGE_MAX, lookupFriend, refreshFriendSummary } from '../lib/friends'
import { initialOf } from '../lib/myProfile'
import { actorName, avatarColorOf, type FriendLookup, type FriendView, serverOf } from '../lib/views'
import { Avatar } from './Avatar'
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

/** `olena`, `@olena`, `olena@server` or `@olena@server`, without spaces. */
const ADDRESS = /^@?[^\s@]+(?:@[^\s@]+)?$/u
/** Wait this long after the last keystroke before looking up. */
const LOOKUP_DELAY = 400

type Lookup =
  | { status: 'idle' }
  | { status: 'invalid' }
  | { status: 'searching' }
  | { status: 'found'; person: FriendLookup }
  | { status: 'failed'; error: unknown }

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
  const [address, setAddress] = useState('')
  // The answer for one address (and try): what is shown is worked out from it below.
  const [answer, setAnswer] = useState<{ key: string; lookup: Lookup } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState('')
  // Each opening of the dialog: a late answer from an earlier one changes nothing here.
  const session = useRef(0)
  // Requests sent or accepted so far, so a lookup can tell it may have read too early.
  const writes = useRef(0)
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
    setAddress('')
    setAnswer(null)
    setMessage('')
    setSendError('')
    setBusy(false)
    session.current += 1
    onClose()
  }

  const value = address.trim()
  const valid = ADDRESS.test(value)
  const key = `${value}#${attempt}`
  const lookup: Lookup = !value
    ? { status: 'idle' }
    : !valid
      ? { status: 'invalid' }
      : answer?.key === key
        ? answer.lookup
        : { status: 'searching' }
  // The address on screen now, for answers that arrive after it changed.
  const shownKey = useRef(key)
  useEffect(() => {
    shownKey.current = key
  }, [key])

  useEffect(() => {
    if (!value || !valid) return
    let live = true
    const look = () => {
      const writesBefore = writes.current
      const settle = (lookup: Lookup) => {
        if (!live) return
        // A request sent or accepted meanwhile may be missing from this answer: read again.
        if (writes.current !== writesBefore) look()
        else setAnswer({ key, lookup })
      }
      lookupFriend(value).then(
        (person) => settle({ status: 'found', person }),
        (error: unknown) => settle({ status: 'failed', error }),
      )
    }
    const timer = setTimeout(look, LOOKUP_DELAY)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [value, valid, key])

  // The server of the person found: a request to someone elsewhere goes there.
  const theirServer = lookup.status === 'found' ? serverOf(lookup.person.actor.handle) : undefined

  /** The name and server the address names, for the messages. */
  function parts() {
    const [name, server] = value.replace(/^@/, '').split('@')
    return { name, server: server ?? ownServer }
  }

  async function act(step: () => Promise<FriendView>) {
    if (lookup.status !== 'found') return
    const opened = session.current
    // The draft, the card and its error now may belong to someone else, or a later opening.
    const stillHere = () => session.current === opened && shownKey.current === key
    setBusy(true)
    setSendError('')
    try {
      const result = await step()
      writes.current += 1
      const person = { ...lookup.person, ...result }
      // Only while this address is still the one shown: a newer lookup keeps its answer.
      if (stillHere()) {
        setAnswer({ key, lookup: { status: 'found', person } })
        setMessage('')
      }
      onChanged(result)
      void refreshFriendSummary()
    } catch (failure) {
      if (stillHere()) setSendError(errorText(failure))
    } finally {
      // Busy disables every card, so in one opening the request ending is the only one.
      if (session.current === opened) setBusy(false)
    }
  }

  function send(e: FormEvent) {
    e.preventDefault()
    if (lookup.status !== 'found' || lookup.person.friendship !== 'none') return
    const handle = lookup.person.actor.handle ?? value
    void act(() => askFriend(handle, message.trim() || undefined))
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
              onChange={(e) => {
                setAddress(e.target.value)
                setSendError('')
                // The note was written for the previous address, not whoever this one names.
                setMessage('')
              }}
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
                  setAddress('')
                  setSendError('')
                  setMessage('')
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
              <FailedLookup error={lookup.error} parts={parts()} onRetry={() => setAttempt((n) => n + 1)} />
            )}
            {lookup.status === 'found' && (
              <form className={styles.person} onSubmit={send}>
                <div className={styles.personHead}>
                  <Avatar
                    initial={initialOf(actorName(lookup.person.actor))}
                    color={avatarColorOf(lookup.person.actor.handle ?? lookup.person.actor.id)}
                    src={lookup.person.actor.avatar?.smallUrl}
                    banned={lookup.person.actor.banned}
                    size={48}
                  />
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
                      <Button
                        disabled={busy}
                        onClick={() => void act(() => acceptFriend(lookup.person.actor.handle ?? value))}
                      >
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
                    onChange={(e) => setMessage(e.target.value)}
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
  const code = error instanceof ApiError ? error.code : ''
  if (code === 'FRIEND_SELF')
    return <Notice icon="me">{t('friends.lookup.self')}</Notice>
  // Nobody by that name: here, or on the other server.
  if (code === 'PROFILE_NOT_FOUND' || code === 'ACTOR_NOT_FOUND')
    return (
      <Notice icon="alert" tone="warn">
        {t('friends.lookup.notFound', parts)}
      </Notice>
    )
  if (error instanceof ApiError && error.status < 500 && code !== 'NETWORK_ERROR')
    return (
      <Notice icon="alert" tone="warn">
        {errorText(error)}
      </Notice>
    )
  // No answer, or a broken one: worth another try. When the other server is silent, this one says so in its message.
  return (
    <Notice icon="alert" tone="warn" action={<Button size="sm" variant="secondary" onClick={onRetry}>{t('app.retry')}</Button>}>
      {code === 'SERVER_UNREACHABLE' ? errorText(error) : t('friends.lookup.noAnswer')}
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
