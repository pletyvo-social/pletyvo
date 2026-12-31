import { ApiError, errorText } from '@pletyvo/api-client/api'
import { cancelPendingPost, refreshPendingPosts, usePendingPosts } from '@pletyvo/core/pendingPosts'
import { actorName } from '@pletyvo/core/views'
import type { PendingPost } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, View } from 'react-native'
import { radius, space } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { ActorAvatar } from '../../ui/ActorAvatar'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { Notice } from '../../ui/Notice'
import { LiveText, Text } from '../../ui/Text'

type Props = {
  /** Only those for these walls; without any, all of them. */
  walls?: readonly string[]
  /** One of them is no longer there: published, most often. */
  onGone: () => void
}

/** The person's own posts whose photos and videos the server still processes. */
export function PendingPosts({ walls, onGone }: Props) {
  const posts = usePendingPosts(walls, onGone)
  return posts.map((post) => <PendingCard key={post.id} post={post} />)
}

function PendingCard({ post }: { post: PendingPost }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const [state, setState] = useState<{ busy: boolean; failed?: string }>({ busy: false })

  async function cancel() {
    setState({ busy: true })
    try {
      await cancelPendingPost(post.id)
      setState({ busy: false })
    } catch (error) {
      // It was published, or failed, meanwhile.
      if (error instanceof ApiError && error.status === 404) void refreshPendingPosts()
      setState({ busy: false, failed: error instanceof ApiError && error.status === 404 ? undefined : errorText(error) })
    }
  }

  const inIt = [post.photos > 0 && t('pending.photos', { count: post.photos }), post.videos > 0 && t('pending.videos', { count: post.videos })]
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <ActorAvatar actor={post.author} size={40} />
        <View style={styles.names}>
          <Text weight="strong">{actorName(post.author)}</Text>
          <Text size="tiny" tone="muted">
            {inIt.filter(Boolean).join(', ')}
          </Text>
        </View>
        <View style={styles.badge}>
          <ActivityIndicator size="small" color={colors.text} style={styles.turning} />
          <Text size="tiny" weight="strong">
            {t('pending.label')}
          </Text>
        </View>
      </View>
      {post.text !== '' && <Text>{post.text}</Text>}
      <LiveText size="small" tone="muted">
        {t('pending.explain')}
      </LiveText>
      {state.failed !== undefined && <Notice error>{state.failed}</Notice>}
      <Button variant="secondary" size="sm" disabled={state.busy} onPress={() => void cancel()} style={styles.cancel}>
        {t('pending.cancel')}
      </Button>
    </Card>
  )
}

const useStyles = themed((color) => ({
  card: { gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  names: { flex: 1, gap: 2 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: space[1],
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: color.active,
  },
  turning: { transform: [{ scale: 0.7 }] },
  cancel: { alignSelf: 'flex-start' },
}))
