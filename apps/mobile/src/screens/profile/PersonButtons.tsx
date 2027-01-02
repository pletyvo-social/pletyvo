import { useWriteTo } from '@pletyvo/core/messages/useWriteTo'
import { useFriendship } from '@pletyvo/core/useFriendship'
import type { Friendship } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type PressableInstance, View } from 'react-native'
import { open } from '../../shell/open'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ask } from '../../ui/ask'
import { Button } from '../../ui/Button'
import { Menu } from '../../ui/Menu'
import { LiveText } from '../../ui/Text'
import { useLead } from '../../ui/useLead'

type Props = {
  /** Whom it is about: their handle. */
  handle: string
  /** Their name, for the question. */
  name: string
  friendship: Friendship
  onChange: (friendship: Friendship) => void
  /** Banned on this server: nothing starts a tie with them (the server would refuse), but one can still be ended. */
  banned?: boolean
  /** With a button that opens the conversation with them. */
  writes?: boolean
  /** They are on another server. */
  remote?: boolean
}

/**
 * Where the user stands with someone, and the next step: ask, take back the
 * request, accept or turn down theirs, or stop being friends (after asking).
 */
export function PersonButtons({ handle, name, friendship, onChange, banned = false, writes = false, remote = false }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { busy, error, ...steps } = useFriendship(handle, friendship, onChange)
  const conversation = useWriteTo(handle, { remote, open })
  const [menu, setMenu] = useState(false)
  const lead = useLead()
  /** Where the two stand now: a screen reader goes on there, since what was pressed is gone. */
  const now = useRef<PressableInstance>(null)
  const take = async (step: Promise<boolean>) => {
    if (await step) lead(() => now.current)
  }

  async function end() {
    const title = t('friends.removeTitle', { name })
    if (await ask({ title, body: t('friends.removeBody'), confirm: t('friends.removeConfirm') })) await take(steps.end())
  }

  const standing =
    friendship === 'requested'
      ? {
          words: t('friends.requested'),
          icon: 'clock' as const,
          menu: t('friends.requestedMenu'),
          items: [{ id: 'cancel', label: t('friends.cancelRequest'), icon: 'close' as const, onSelect: () => void take(steps.drop()) }],
        }
      : {
          words: t('friends.areFriends'),
          icon: 'check' as const,
          menu: t('friends.friendsMenu'),
          items: [{ id: 'remove', label: t('friends.remove'), icon: 'userMinus' as const, onSelect: () => void end() }],
        }

  return (
    <View style={styles.root}>
      <View style={styles.buttons}>
        {friendship === 'none' && !banned && (
          <Button ref={now} icon="userPlus" busy={busy} onPress={() => void take(steps.ask())} style={styles.button}>
            {t('friends.add')}
          </Button>
        )}
        {friendship === 'incoming' && !banned && (
          <Button ref={now} icon="check" disabled={busy} onPress={() => void take(steps.accept())} style={styles.button}>
            {t('friends.accept')}
          </Button>
        )}
        {friendship === 'incoming' && (
          <Button variant="secondary" disabled={busy} onPress={() => void take(steps.drop())} style={styles.button}>
            {t('friends.decline')}
          </Button>
        )}
        {(friendship === 'requested' || friendship === 'friends') && (
          <Button ref={now} variant="secondary" icon={standing.icon} busy={busy} onPress={() => setMenu(true)} style={styles.button}>
            {standing.words}
          </Button>
        )}
        {writes && (
          <Button variant="secondary" icon="messages" busy={conversation.busy} onPress={() => void conversation.write()} style={styles.button}>
            {t('messages.write')}
          </Button>
        )}
      </View>
      {conversation.error !== '' && (
        <LiveText size="small" weight="strong" tone="like">
          {conversation.error}
        </LiveText>
      )}
      {conversation.hidden && (
        <Button variant="quiet" flush accessibilityRole="link" onPress={() => open('/me/edit')}>
          {t('messages.errors.privacyLink')}
        </Button>
      )}
      {error !== '' && (
        <LiveText size="small" weight="strong" tone="like">
          {error}
        </LiveText>
      )}
      <Menu label={standing.menu} items={standing.items} open={menu} onOpenChange={setMenu} />
    </View>
  )
}

const useStyles = themed(() => ({
  root: { gap: space[2] },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  // Side by side while their words fit, else one below the other.
  button: { flexGrow: 1 },
}))
