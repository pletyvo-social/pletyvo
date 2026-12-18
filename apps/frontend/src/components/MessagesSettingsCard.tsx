import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { changeRecoveryKey, loadE2ee, useE2ee } from '../lib/e2ee/account'
import { type Blocked, listBlocks, unblock } from '../lib/messages/api'
import { initialOf } from '../lib/myProfile'
import { actorName, avatarOf } from '../lib/views'
import { messagingErrorText } from '../pages/messages/errors'
import { RecoveryKeyCard, StartOverDialog } from '../pages/messages/Setup'
import { Avatar } from './Avatar'
import { Button } from './Button'
import { Card, CardTitle } from './Card'
import { LoadState } from './LoadState'
import styles from './MessagesSettingsCard.module.css'

/**
 * Settings of encrypted messages: the recovery key, starting over, and the
 * people the person blocked. Not in the design: built in its card style.
 */
export function MessagesSettingsCard() {
  const { t } = useTranslation()
  const e2ee = useE2ee()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [resetOpen, setResetOpen] = useState(false)

  if (e2ee.status === 'confirm') return <RecoveryKeyCard state={e2ee} />

  return (
    <Card>
      <CardTitle>{t('messages.settings.title')}</CardTitle>
      {e2ee.status === 'ready' ? (
        <>
          <p className={styles.text}>{t('messages.settings.on', { version: e2ee.device.keyVersion })}</p>
          <div className={styles.buttons}>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError(null)
                changeRecoveryKey()
                  .catch(setError)
                  .finally(() => setBusy(false))
              }}
            >
              {t('messages.settings.newRecoveryKey')}
            </Button>
            <Button variant="secondary" onClick={() => setResetOpen(true)}>
              {t('messages.reset.button')}
            </Button>
          </div>
          <p className={styles.hint}>{t('messages.settings.recoveryHint')}</p>
          {error !== null && (
            <p role="alert" className={styles.error}>
              {messagingErrorText(error)}
            </p>
          )}
          <StartOverDialog open={resetOpen} onClose={() => setResetOpen(false)} />
        </>
      ) : e2ee.status === 'off' ? (
        <p className={styles.text}>
          {t('messages.settings.off')} <Link to="/messages">{t('messages.settings.turnOn')}</Link>
        </p>
      ) : e2ee.status === 'locked' ? (
        <p className={styles.text}>
          {t('messages.settings.locked')} <Link to="/messages">{t('messages.settings.open')}</Link>
        </p>
      ) : e2ee.status === 'confirmElsewhere' ? (
        <p className={styles.text}>{t('messages.recovery.elsewhere')}</p>
      ) : (
        <LoadState failed={e2ee.status === 'failed'} onRetry={() => void loadE2ee()} />
      )}
      <BlockedPeople />
    </Card>
  )
}

/** The people the person blocked, newest first, each with Unblock. */
function BlockedPeople() {
  const { t } = useTranslation()
  const [items, setItems] = useState<Blocked[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [failed, setFailed] = useState<unknown>(null)
  const [error, setError] = useState<unknown>(null)

  const load = useCallback((after?: string) => {
    listBlocks(20, after).then(
      (page) => {
        setItems((now) => (after && now ? [...now, ...page.items] : page.items))
        setCursor(page.nextCursor)
      },
      (cause: unknown) => setFailed(cause),
    )
  }, [])

  useEffect(() => load(), [load])

  return (
    <section className={styles.blocked} aria-labelledby="blocked-title">
      <h3 id="blocked-title" className={styles.subtitle}>
        {t('messages.settings.blocked')}
      </h3>
      {items === null ? (
        <LoadState
          failed={failed !== null}
          message={failed ? messagingErrorText(failed) : undefined}
          onRetry={() => {
            setFailed(null)
            load()
          }}
        />
      ) : items.length === 0 ? (
        <p className={styles.hint}>{t('messages.settings.noBlocked')}</p>
      ) : (
        <ul className={styles.people}>
          {items.map(({ actor }) => {
            const name = actorName(actor)
            const avatar = avatarOf(actor)
            return (
              <li key={actor.id} className={styles.person}>
                <Avatar initial={initialOf(name)} color={avatar.color} src={avatar.src} size={36} banned={avatar.banned} />
                <span className={styles.who}>
                  <b>{name}</b>
                  <span>{actor.handle}</span>
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!actor.handle) return
                    setError(null)
                    unblock(actor.handle).then(
                      () => setItems((now) => now?.filter((item) => item.actor.id !== actor.id) ?? null),
                      (cause: unknown) => setError(cause),
                    )
                  }}
                >
                  {t('messages.thread.unblock')}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {cursor && (
        <Button variant="secondary" size="sm" onClick={() => load(cursor)}>
          {t('messages.list.more')}
        </Button>
      )}
      {error !== null && (
        <p role="alert" className={styles.error}>
          {messagingErrorText(error)}
        </p>
      )}
    </section>
  )
}
