import { useReactors } from '@pletyvo/core/useReactors'
import { signedName } from '@pletyvo/core/views'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ActorAvatar } from '../../ui/ActorAvatar'
import { Button } from '../../ui/Button'
import { Picture } from '../../ui/EmojiGrid'
import { LoadState } from '../../ui/LoadState'
import { Sheet } from '../../ui/Sheet'
import { LiveText, Text } from '../../ui/Text'

/** Everyone who reacted to a comment, each with their emoji, in a sheet. They are asked for once it opens. */
export function WhoReacted({ commentId, open, onClose }: { commentId: string; open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Sheet title={t('reactions.who')} open={open} onClose={onClose}>
      <Reactors commentId={commentId} />
    </Sheet>
  )
}

function Reactors({ commentId }: { commentId: string }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { loaded, restart, loadMore } = useReactors(commentId)
  if (loaded.status !== 'ready') {
    return <LoadState failed={loaded.status === 'failed'} message={t('reactions.loadFailed')} onRetry={restart} />
  }
  const { items, more } = loaded.data
  return (
    <View>
      {items.map(({ actor, emoji }) => (
        <View key={actor.id} testID="reactor" accessible accessibilityLabel={`${signedName(actor)}, ${emoji}`} style={styles.reactor}>
          <ActorAvatar actor={actor} size={28} />
          <Text style={styles.name}>{signedName(actor)}</Text>
          <Picture emoji={emoji} size={20} />
        </View>
      ))}
      {more === 'failed' && (
        <LiveText size="small" weight="medium" tone="like">
          {t('reactions.loadFailed')}
        </LiveText>
      )}
      {more !== 'done' && (
        <Button variant="quiet" busy={more === 'loading'} onPress={loadMore}>
          {t('reactions.showMore')}
        </Button>
      )}
    </View>
  )
}

const useStyles = themed(() => ({
  reactor: { flexDirection: 'row', alignItems: 'center', gap: space[3], minHeight: TOUCH, paddingVertical: space[1] },
  name: { flex: 1 },
}))
