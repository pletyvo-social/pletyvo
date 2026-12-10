import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Card, CardTitle } from '../components/Card'
import { Composer, type PostDraft } from '../components/Composer'
import { postFromDraft } from '../lib/posts'
import { PostList } from '../components/PostList'
import { FilterTabs } from '../components/FilterTabs'
import {
  HOME_SERVER,
  ME_ID,
  type Post,
  federatedServerCount,
  feedPosts,
  groups,
  myGroupIds,
  users,
} from '../mocks/data'
import page from './Page.module.css'
import styles from './FeedPage.module.css'

type Tab = 'all' | 'friends' | 'groups'

export function FeedPage() {
  const { t } = useTranslation()
  const me = users[ME_ID]
  const [tab, setTab] = useState<Tab>('all')
  const [posts, setPosts] = useState<Post[]>(feedPosts)

  const visible = posts.filter((p) =>
    tab === 'all' ? true : tab === 'groups' ? p.author.kind === 'group' : p.author.kind === 'user',
  )

  function publish(draft: PostDraft) {
    // A post from the feed goes on the author's own wall, as in the backend.
    const post = postFromDraft(draft, { kind: 'user', userId: ME_ID }, { kind: 'wall', userId: ME_ID })
    setPosts((prev) => [post, ...prev])
  }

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
          <Avatar initial={me.initial} color={me.avatarColor} size={40} className={styles.composerAvatar} />
          <div className={styles.composerBody}>
            <Composer
              label={t('feed.newPost')}
              placeholder={t('feed.newPostPlaceholder')}
              rows={1}
              place="ownWall"
              onSubmit={publish}
            />
          </div>
        </Card>

        {visible.length === 0 && <p className={page.mutedText}>{t('feed.empty')}</p>}
        <PostList posts={visible} showServer onDelete={(post) => setPosts((prev) => prev.filter((p) => p !== post))} />
      </main>

      <aside className={page.aside}>
        <Card>
          <CardTitle>{t('feed.myGroups')}</CardTitle>
          <div className={page.linkList}>
            {myGroupIds.map((id) => (
              <Link key={id} to={`/g/${groups[id].slug}`}>
                {groups[id].name}
              </Link>
            ))}
            <Link to="/groups" className={page.secondaryLink}>
              {t('feed.allGroups', { count: me.stats?.groups ?? myGroupIds.length })}
            </Link>
          </div>
        </Card>
        <Card>
          <CardTitle>{t('feed.yourServer')}</CardTitle>
          <p className={page.mutedText}>
            <Trans
              i18nKey="feed.yourServerText"
              values={{ host: HOME_SERVER, count: federatedServerCount }}
              components={{ b: <b /> }}
            />
          </p>
          <Link to="/settings" className={styles.small}>
            {t('feed.moveProfile')}
          </Link>
        </Card>
      </aside>
    </div>
  )
}
