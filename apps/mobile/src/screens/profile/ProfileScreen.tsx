import { ApiError, errorText } from '@pletyvo/api-client/api'
import { photosPath } from '@pletyvo/core/albums'
import { initialOf, useMyProfile } from '@pletyvo/core/myProfile'
import { type PostDraft, publishPost } from '@pletyvo/core/posts'
import { blocksOf, ownPhotosIn, type ProfileBlock, withFriendship, withPost } from '@pletyvo/core/profilePage'
import { usePosts } from '@pletyvo/core/usePosts'
import { useResource } from '@pletyvo/core/useResource'
import { actorName, avatarColorOf, serverOf } from '@pletyvo/core/views'
import type { Friendship, Post, ProfileView } from '@pletyvo/types'
import { Stack } from 'expo-router'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { open, openLink } from '../../shell/open'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Avatar } from '../../ui/Avatar'
import { Button } from '../../ui/Button'
import { Card, CardTitle } from '../../ui/Card'
import { LoadState } from '../../ui/LoadState'
import { Notice } from '../../ui/Notice'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { Composer } from '../posts/Composer'
import { useDeleted } from '../posts/deleted'
import { PendingPosts } from '../posts/PendingPosts'
import { PostList } from '../posts/PostList'
import { Hero, Names } from './Hero'
import { PersonButtons } from './PersonButtons'
import { ProfilePhotos } from './ProfilePhotos'

type Props = {
  /** Whose page it is; one's own without it. A person of another server goes by their address, `@name@server`. */
  username?: string
}

/** A person's page and wall. */
export function ProfileScreen(props: Props) {
  // Bumped to read the whole page again: a profile for friends only opens to who has just become one.
  const [opened, setOpened] = useState(0)
  return <Profile key={opened} {...props} onOpened={() => setOpened((n) => n + 1)} />
}

function Profile({ username, onOpened }: Props & { onOpened: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const wall = encodeURIComponent(username ?? 'me')
  const { profile: mine } = useMyProfile()
  const profile = useResource<ProfileView>(`/profiles/${wall}`)
  const posts = usePosts(`/walls/${wall}/posts`)
  const [gone, setGone] = useState(false)
  // Bumped to read their albums again.
  const [photosVersion, setPhotosVersion] = useState(0)
  const { loaded } = profile
  const view = loaded.status === 'ready' ? loaded.data : null

  function count(post: Post, by: 1 | -1) {
    profile.update((now) => withPost(now, post, by))
    if (ownPhotosIn(post) > 0) setPhotosVersion((version) => version + 1)
  }
  useDeleted((post) => {
    if (post.wall.handle === view?.handle) count(post, -1)
  })

  /** The person, and once they can be seen all else that isn't there yet: what was here before isn't shown any longer when they have hidden it. */
  async function refresh() {
    try {
      await profile.refreshOrThrow()
      setPhotosVersion((version) => version + 1)
      const now = profile.now()
      if (view && !isWhole(view) && now && isWhole(now)) await posts.refreshOrThrow()
    } catch (error) {
      if (!isMissing(error)) throw error
      setGone(true)
    }
  }

  if (gone || (loaded.status === 'failed' && isMissing(loaded.error))) {
    return (
      <Screen>
        <Card>
          <Text>{t('profile.notFound')}</Text>
        </Card>
      </Screen>
    )
  }
  if (!view) {
    return (
      <Screen refresh={refresh}>
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={profile.retry}
        />
      </Screen>
    )
  }

  const name = actorName(view)
  // On one's own page the bar says that it is.
  const title = !view.isOwner && <Stack.Screen options={{ title: name }} />
  const remote = serverOf(view.handle) !== serverOf(mine.handle)
  const buttonsFor = (onChange: (friendship: Friendship) => void) =>
    view.friendship && <PersonButtons handle={view.handle} name={name} friendship={view.friendship} onChange={onChange} writes remote={remote} />

  if (!isWhole(view)) {
    return (
      <Screen refresh={refresh}>
        {title}
        <Basics view={view}>
          {view.banned ? (
            <Notice error>{t('profile.banned')}</Notice>
          ) : view.friendsOnly ? (
            <>
              <Text tone="muted">{t('profile.friendsOnly')}</Text>
              {buttonsFor((friendship) => (friendship === 'friends' ? onOpened() : profile.update((now) => ({ ...now, friendship }))))}
            </>
          ) : (
            <Elsewhere view={view} />
          )}
        </Basics>
      </Screen>
    )
  }

  const isMe = view.isOwner
  const photosAt = photosPath(isMe ? undefined : remote ? view.handle : view.username)
  const blocks = blocksOf(view)

  async function publish(draft: PostDraft) {
    const post = await publishPost(username ?? 'me', draft)
    if (post) {
      posts.add(post)
      count(post, 1)
    }
    return post
  }

  return (
    <>
      {title}
      <PostList
        of={posts}
        empty={t('post.empty')}
        wallHandle={view.handle}
        refresh={refresh}
        above={
          <View style={styles.above}>
            <Hero
              view={view}
              photosAt={photosAt}
              remote={remote}
              seenBy={isMe ? t(`profile.visibleWho.${mine.profileVisibility}`) : undefined}
              buttons={isMe ? <OwnButtons /> : buttonsFor((friendship) => profile.update((now) => withFriendship(now, friendship)))}
            />
            <Blocks blocks={blocks.above} />
            {view.counts.photos > 0 && <ProfilePhotos who={wall} to={photosAt} count={view.counts.photos} version={photosVersion} />}
            <Card>
              <CardTitle count={view.unreachable ? undefined : t('profile.wallCount', { count: view.counts.posts })}>{t('profile.wall')}</CardTitle>
              {/* Another server's wall is written on there, not from here. */}
              {remote ? null : view.permissions.post ? (
                <Composer
                  wall={isMe ? 'me' : (username ?? 'me')}
                  place={isMe ? 'ownWall' : 'otherWall'}
                  label={t('profile.writeOnWall')}
                  placeholder={t(isMe ? 'profile.wallPlaceholder' : 'profile.otherWallPlaceholder')}
                  hint={isMe ? undefined : t('composer.hint.otherWall')}
                  onPublish={publish}
                />
              ) : (
                <Text tone="muted">{t(isMe ? 'profile.wallClosed' : 'profile.otherWallClosed')}</Text>
              )}
            </Card>
            <PendingPosts
              walls={view.username ? [view.username] : []}
              onGone={async () => {
                for (const post of await posts.refresh()) count(post, 1)
              }}
            />
          </View>
        }
        below={<Blocks blocks={blocks.below} />}
      />
    </>
  )
}

/** Whether there is more to see than who they are: for a banned person, a stranger's eyes or one whose server says no more, there isn't. */
const isWhole = (view: ProfileView) => !view.banned && !view.friendsOnly && !view.elsewhere

const isMissing = (error: unknown) => error instanceof ApiError && error.status === 404

function OwnButtons() {
  const { t } = useTranslation()
  const styles = useStyles()
  return (
    <View style={styles.buttons}>
      <Button variant="secondary" accessibilityRole="link" onPress={() => open('/me/edit#appearance')} style={styles.button}>
        {t('profile.customize')}
      </Button>
      <Button accessibilityRole="link" onPress={() => open('/me/edit')} style={styles.button}>
        {t('profile.edit')}
      </Button>
    </View>
  )
}

/** A page with nothing but who it is, and why. */
function Basics({ view, children }: { view: ProfileView; children: ReactNode }) {
  const styles = useStyles()
  return (
    <Card>
      <Avatar
        initial={initialOf(actorName(view))}
        color={avatarColorOf(view.handle)}
        src={view.appearance.avatar?.url}
        size={96}
        banned={view.banned}
      />
      <View style={styles.who}>
        <Names view={view} />
        {!view.banned && !view.friendsOnly && view.summary && <Text selectable>{view.summary}</Text>}
      </View>
      {children}
    </Card>
  )
}

/** For someone whose server doesn't answer for its people (it isn't Pletyvo, or an older one): the way to their full page there. */
function Elsewhere({ view }: { view: ProfileView }) {
  const { t } = useTranslation()
  const server = serverOf(view.handle)
  return (
    <>
      <Text tone="muted">{t('profile.elsewhere', { server })}</Text>
      <Button variant="secondary" icon="external" accessibilityRole="link" onPress={() => openLink(view.url)}>
        {t('profile.openElsewhere', { server })}
      </Button>
    </>
  )
}

/** Music and a quote, in the given order: what the person chose to show about themselves. */
function Blocks({ blocks }: { blocks: ProfileBlock[] }) {
  const { t } = useTranslation()
  const styles = useStyles()
  if (blocks.length === 0) return null
  return (
    <Card style={styles.blocks}>
      {blocks.map(({ section, text }) =>
        section === 'quote' ? (
          <View key={section} style={styles.quote}>
            <Text size="title" selectable style={styles.quoteWords}>
              {text}
            </Text>
          </View>
        ) : (
          <View key={section} style={styles.block}>
            <Text size="small" weight="strong" tone="muted" accessibilityRole="header">
              {t('profile.blocks.music')}
            </Text>
            <Text selectable>{text}</Text>
          </View>
        ),
      )}
    </Card>
  )
}

const useStyles = themed((color) => ({
  above: { gap: 10, paddingBottom: 10 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  button: { flexGrow: 1 },
  who: { gap: space[2] },
  blocks: { gap: space[4] },
  block: { gap: space[1] },
  quote: { paddingLeft: space[4], borderLeftWidth: 3, borderLeftColor: color.badge },
  quoteWords: { fontStyle: 'italic', lineHeight: 26 },
}))
