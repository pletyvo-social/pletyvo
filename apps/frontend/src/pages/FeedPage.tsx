import { useLoadedInstance } from '@pletyvo/core/instance'
import { initialOf, nameOf, useMyProfile } from '@pletyvo/core/myProfile'
import { publishPost } from '@pletyvo/core/posts'
import { usePosts } from '@pletyvo/core/usePosts'
import { useResource } from '@pletyvo/core/useResource'
import { avatarColorOf, serverOf } from '@pletyvo/core/views'
import type { GroupSummary, Page } from '@pletyvo/types'
import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Card, CardTitle } from '../components/Card'
import { Composer } from '../components/Composer'
import { FilterTabs } from '../components/FilterTabs'
import { PendingPosts } from '../components/PendingPosts'
import { PostStream } from '../components/PostStream'
import { RulesLink } from '../components/RulesLink'
import page from './Page.module.css'
import styles from './FeedPage.module.css'

type Tab = 'all' | 'friends' | 'groups'

/** `GET /api/v1/profiles/me/federation`. */
type Federation = {
  /** Other servers with people who follow the user or whom the user follows. */
  remoteServerCount: number
}

export function FeedPage() {
  const { t } = useTranslation()
  const { profile: mine } = useMyProfile()
  const [tab, setTab] = useState<Tab>('all')
  // The user's own wall and their groups' walls, newest first.
  const feed = usePosts('/feed')
  const groups = useResource<Page<GroupSummary>>('/groups/mine?limit=50')
  const federation = useResource<Federation>('/profiles/me/federation')
  const server = useLoadedInstance()
  const serverFriends =
    federation.loaded.status === 'ready'
      ? t('feed.yourServerFriends', { count: federation.loaded.data.remoteServerCount })
      : null
  // The side cards show whole, once what they list is in, so neither grows
  // and moves the other; below the feed (narrow screens) they wait for it too.
  const asideReady = groups.loaded.status !== 'loading' && federation.loaded.status !== 'loading' && server !== undefined

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <h1 className="visually-hidden">{t('feed.title')}</h1>
        <div className={styles.toolbar}>
          <FilterTabs<Tab>
            label={t('feed.filter')}
            value={tab}
            onChange={setTab}
            options={[
              { value: 'all', label: t('feed.tabs.all') },
              { value: 'friends', label: t('feed.tabs.friends') },
              { value: 'groups', label: t('feed.tabs.groups') },
            ]}
          />
          <span className={styles.chrono}>{t('feed.chrono')}</span>
        </div>

        <Card className={styles.composer}>
          <Avatar
            initial={initialOf(nameOf(mine))}
            color={avatarColorOf(mine.handle)}
            src={mine.avatarUrl}
            size={40}
            className={styles.composerAvatar}
          />
          <div className={styles.composerBody}>
            <Composer
              label={t('feed.newPost')}
              placeholder={t('feed.newPostPlaceholder')}
              rows={1}
              place="ownWall"
              // A post from the feed goes on the author's own wall, as in the backend.
              onSubmit={async (draft) => {
                const post = await publishPost('me', draft)
                if (post) feed.add(post)
              }}
            />
          </div>
        </Card>

        <PendingPosts onGone={() => void feed.refresh()} />

        <PostStream
          stream={feed}
          empty={t('feed.empty')}
          filter={tab === 'all' ? undefined : (post) => post.wall.type === (tab === 'groups' ? 'group' : 'person')}
          showServer
        />
      </main>

      <aside className={page.aside} data-waiting={feed.status === 'loading' || !asideReady || undefined}>
        {asideReady && (
          <>
            <Card>
              <CardTitle>{t('feed.myGroups')}</CardTitle>
              {groups.loaded.status === 'ready' && (
                <div className={page.linkList}>
                  {groups.loaded.data.items.slice(0, 5).map((group) => (
                    <Link key={group.slug} to={`/g/${group.slug}`}>
                      {group.name}
                    </Link>
                  ))}
                  <Link to="/groups" className={page.secondaryLink}>
                    {groups.loaded.data.items.length > 0
                      ? t('feed.allGroups', { count: groups.loaded.data.items.length })
                      : t('group.listEmpty')}
                  </Link>
                </div>
              )}
            </Card>
            <Card>
              <CardTitle>{t('feed.yourServer')}</CardTitle>
              <p className={page.mutedText}>
                <Trans
                  i18nKey="feed.yourServerHost"
                  values={{ host: serverOf(mine.handle) }}
                  components={{ b: <b /> }}
                />{' '}
                {serverFriends}
              </p>
              {server && server.rules.length > 0 && (
                <p className={page.mutedText}>
                  <RulesLink server={server}>{t('auth.serverRules')}</RulesLink>
                </p>
              )}
            </Card>
          </>
        )}
      </aside>
    </div>
  )
}
