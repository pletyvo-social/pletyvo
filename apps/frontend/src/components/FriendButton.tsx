import { errorText } from '@pletyvo/api-client/api'
import { acceptFriend, askFriend, dropFriendRequest, refreshFriendSummary, unfriend } from '@pletyvo/core/friends'
import type { Friendship } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { buttonClassName } from './buttonClassName'
import { ConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { Menu } from './Menu'
import styles from './FriendButton.module.css'

type Props = {
  /** Whom it is about: their handle. */
  handle: string
  /** Their name, for the confirmation. */
  name: string
  friendship: Friendship
  /** Banned on this server: nothing starts a tie with them (the server would refuse), but one can still be ended. */
  banned?: boolean
  onChange: (friendship: Friendship) => void
}

/**
 * Where the user stands with someone, and the next step: ask, take back the
 * request, accept or turn down theirs, or stop being friends (after asking).
 */
export function FriendButton({ handle, name, friendship, banned = false, onChange }: Props) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)

  async function run(step: () => Promise<Friendship>) {
    setBusy(true)
    setError('')
    try {
      onChange(await step())
      void refreshFriendSummary()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }
  const ask = () => run(async () => (await askFriend(handle)).friendship)
  const accept = () => run(async () => (await acceptFriend(handle)).friendship)
  const drop = () =>
    run(async () => {
      await dropFriendRequest(handle, friendship === 'incoming' ? 'incoming' : 'outgoing')
      return 'none'
    })
  const end = () =>
    run(async () => {
      setConfirming(false)
      await unfriend(handle)
      return 'none'
    })

  return (
    <div className={styles.root}>
      <div className={styles.buttons}>
        {friendship === 'none' && !banned && (
          <Button disabled={busy} onClick={() => void ask()}>
            <Icon name="userPlus" size={18} />
            {t('friends.add')}
          </Button>
        )}
        {friendship === 'requested' && (
          <Menu
            label={t('friends.requestedMenu')}
            buttonClassName={buttonClassName('secondary')}
            trigger={
              <>
                <Icon name="clock" size={18} />
                {t('friends.requested')}
              </>
            }
            items={[{ id: 'cancel', label: t('friends.cancelRequest'), icon: 'close', onSelect: () => void drop() }]}
          />
        )}
        {friendship === 'incoming' && (
          <>
            {!banned && (
              <Button disabled={busy} onClick={() => void accept()}>
                <Icon name="check" size={18} />
                {t('friends.accept')}
              </Button>
            )}
            <Button variant="secondary" disabled={busy} onClick={() => void drop()}>
              {t('friends.decline')}
            </Button>
          </>
        )}
        {friendship === 'friends' && (
          <Menu
            label={t('friends.friendsMenu')}
            buttonClassName={buttonClassName('secondary')}
            trigger={
              <>
                <Icon name="check" size={18} />
                {t('friends.areFriends')}
              </>
            }
            items={[
              {
                id: 'remove',
                label: t('friends.remove'),
                icon: 'userMinus',
                onSelect: () => setConfirming(true),
              },
            ]}
          />
        )}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title={t('friends.removeTitle', { name })}
        confirmLabel={t('friends.removeConfirm')}
        onConfirm={() => void end()}
        onCancel={() => setConfirming(false)}
      >
        <p>{t('friends.removeBody')}</p>
      </ConfirmDialog>
    </div>
  )
}
