import { RULES_PATH, useLoadedInstance } from '@pletyvo/core/instance'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { type PostDraft, publishPost } from '@pletyvo/core/posts'
import { usePosts } from '@pletyvo/core/usePosts'
import { useResource } from '@pletyvo/core/useResource'
import { groupPath, serverOf } from '@pletyvo/core/views'
import type { GroupSummary, Page, Post } from '@pletyvo/types'
import { useCallback, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { open } from '../../shell/open'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { OwnAvatar } from '../../ui/ActorAvatar'
import { Card, CardTitle } from '../../ui/Card'
import { FilterTabs } from '../../ui/FilterTabs'
import { Row, Rows } from '../../ui/Row'
import { Text } from '../../ui/Text'
import { Composer } from './Composer'
import { PendingPosts } from './PendingPosts'
import { PostList } from './PostList'

type Tab = 'all' | 'friends' | 'groups'

/** The first page: what friends and groups wrote, newest first. */
export function FeedScreen() {
  const { t } = useTranslation()
  const styles = useStyles()
  const feed = usePosts('/feed')
  const [tab, setTab] = useState<Tab>('all')
  const only = useCallback((post: Post) => tab === 'all' || (post.wall.type === 'group') === (tab === 'groups'), [tab])

  async function publish(draft: PostDraft) {
    const post = await publishPost('me', draft)
    if (post) feed.add(post)
    return post
  }

  return (
    <PostList
      of={feed}
      only={only}
      empty={t('feed.empty')}
      above={
        <View style={styles.above}>
          <View style={styles.filter}>
            <FilterTabs
              label={t('feed.filter')}
              value={tab}
              options={(['all', 'friends', 'groups'] as const).map((value) => ({ value, label: t(`feed.tabs.${value}`) }))}
              onChange={setTab}
            />
            <Text size="small" tone="muted">
              {t('feed.chrono')}
            </Text>
          </View>
          <Card>
            <Composer
              wall="me"
              place="ownWall"
              label={t('feed.newPost')}
              placeholder={t('feed.newPostPlaceholder')}
              avatar={<OwnAvatar size={40} />}
              onPublish={publish}
            />
          </Card>
          <PendingPosts onGone={feed.refresh} />
        </View>
      }
      below={<Below ready={feed.status !== 'loading'} />}
    />
  )
}

/** What the web app has beside the feed: the person's groups, and their server. */
function Below({ ready }: { ready: boolean }) {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  const { loaded: groups } = useResource<Page<GroupSummary>>('/groups/mine?limit=50')
  const { loaded: federation } = useResource<{ remoteServerCount: number }>('/profiles/me/federation')
  const server = useLoadedInstance()
  // All at once: one after another, they would push each other down.
  if (!ready || groups.status === 'loading' || federation.status === 'loading' || server === undefined) return null
  const mine = groups.status === 'ready' ? groups.data.items : null

  return (
    <>
      <Card>
        <CardTitle>{t('feed.myGroups')}</CardTitle>
        {mine && (
          <Rows>
            {mine.slice(0, 5).map((group) => (
              <Row key={group.slug} role="link" color="link" label={group.name} onPress={() => open(groupPath(group.slug))} />
            ))}
            <Row
              role="link"
              color="text-muted"
              label={mine.length > 0 ? t('feed.allGroups', { count: mine.length }) : t('group.listEmpty')}
              onPress={() => open('/groups')}
            />
          </Rows>
        )}
      </Card>
      <Card>
        <CardTitle>{t('feed.yourServer')}</CardTitle>
        <Text size="small" tone="muted">
          <Trans
            i18nKey="feed.yourServerHost"
            values={{ host: serverOf(profile.handle) }}
            components={{ b: <Text weight="strong" tone="text" /> }}
          />
          {federation.status === 'ready' && ` ${t('feed.yourServerFriends', { count: federation.data.remoteServerCount })}`}
        </Text>
        {server && server.rules.length > 0 && (
          <Rows>
            <Row role="link" color="link" label={t('auth.serverRules')} onPress={() => open(RULES_PATH)} />
          </Rows>
        )}
      </Card>
    </>
  )
}

const useStyles = themed(() => ({
  above: { gap: 10, paddingTop: space[3], paddingBottom: 10 },
  filter: { gap: space[2], paddingHorizontal: space[4] },
}))
