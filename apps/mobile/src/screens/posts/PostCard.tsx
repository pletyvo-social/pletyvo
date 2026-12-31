import { errorText } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { deleteRight, placeOf, setPinned } from '@pletyvo/core/posts'
import { postPlainText } from '@pletyvo/core/postText'
import { useLike } from '@pletyvo/core/useLike'
import { actorName, signedName } from '@pletyvo/core/views'
import type { Likes, Post } from '@pletyvo/types'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableProps, View } from 'react-native'
import { radius, space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ask } from '../../ui/ask'
import { AuthorAvatar, AuthorChip, AuthorName, ModeratorsLine, NameInLine, VerifiedMark } from '../../ui/AuthorMarks'
import { pressedStyle } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { Icon, type IconName } from '../../ui/Icon'
import { useKept } from '../../ui/kept'
import { Menu, type MenuItem } from '../../ui/Menu'
import { Notice } from '../../ui/Notice'
import { PostText } from '../../ui/PostText'
import { LiveText, Text } from '../../ui/Text'
import { useFormatAgo, useTimeAgo } from '../../ui/timeAgo'
import { useCopy } from '../../ui/useCopy'
import { Gallery } from './Gallery'
import { SentSticker } from './SentSticker'
import { SharedEmbed } from './SharedEmbed'

type Props = {
  post: Post
  /** The wall whose posts are listed: the card then doesn't say that it is there. */
  wallHandle?: string | null
  /** The authors' addresses, where they aren't all of one person. */
  showHandle?: boolean
  /** Deletes the post; without it, that isn't offered. */
  onDelete?: (post: Post) => Promise<void>
  onPinChange?: (post: Post) => void
}

/** A post with all that one can do to it. */
export function PostCard({ post, wallHandle, showHandle = true, onDelete, onPinChange }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const formatAgo = useFormatAgo()
  const { profile: mine } = useMyProfile()
  const { copied, copy } = useCopy()
  const [sharing, setSharing] = useState(false)
  const [pinFailed, setPinFailed] = useKept('pin failed', false)
  /** What it came to here, until the list brings a newer word of it. */
  const [pin, keepPin] = useKept<{ of: Post; pinned: boolean } | null>('pin', null)
  const pinned = pin?.of === post ? pin.pinned : post.pinned
  const [deletion, setDeletion] = useKept<{ failed?: string } | null>('deletion', null)
  const deleting = deletion !== null && deletion.failed === undefined

  const { author, wall, writtenBy } = post
  const right = onDelete ? deleteRight(post, mine.handle) : null
  const place = placeOf(post)
  const onOtherWall = wall.id !== author.id
  const onShownWall = wallHandle !== undefined && wall.handle === wallHandle
  const shownWall = onOtherWall && !onShownWall ? wall : null

  /** Who alone may read it. */
  const readers =
    post.visibility === 'followers' &&
    t(place === 'group' ? 'post.audience.members' : place === 'ownWall' ? 'post.audience.friends' : 'post.audience.private')
  /** Where alone it shows: no feed has it. */
  const only = post.visibility === 'wall_only' && t(place === 'group' ? 'post.audience.groupOnly' : 'post.audience.wallOnly')
  const note = [
    onOtherWall && onShownWall && wall.type === 'person' && t('post.wroteOnWall'),
    post.share && t('share.note'),
  ].filter(Boolean)

  async function changePin(next: boolean) {
    setPinFailed(false)
    keepPin({ of: post, pinned: next })
    try {
      onPinChange?.(await setPinned(post.id, next))
    } catch {
      keepPin(null)
      setPinFailed(true)
    }
  }

  async function remove() {
    if (!onDelete || !right) return
    // Other servers have it: a public post, or one for the friends of whoever's wall it is on.
    const elsewhere = right === 'author' && (post.visibility === 'public' || (post.visibility === 'followers' && place === 'ownWall'))
    const sure = await ask({
      title: t(`post.delete.title.${right}`),
      body: [t(`post.delete.body.${right}`, { name: signedName(author) }), elsewhere && t('post.delete.federated')]
        .filter(Boolean)
        .join('\n\n'),
      confirm: t('post.delete.confirm'),
    })
    if (!sure) return
    setDeletion({})
    try {
      await onDelete(post)
    } catch (error) {
      setDeletion({ failed: errorText(error) })
    }
  }

  const actions: MenuItem[] = [
    ...(post.permissions.pin
      ? [{ id: 'pin', label: t(pinned ? 'post.unpin' : 'post.pin'), icon: 'pin' as const, onSelect: () => void changePin(!pinned) }]
      : []),
    ...(right ? [{ id: 'delete', label: t('post.delete.action'), icon: 'trash' as const, onSelect: () => void remove() }] : []),
  ]

  return (
    <Card style={[styles.card, pinned && styles.pinned, deleting && styles.deleting]} pointerEvents={deleting ? 'none' : 'auto'}>
      {pinned && (
        <View style={styles.pinLine}>
          <Icon name="pin" size={14} color="link" />
          <Text size="tiny" weight="strong" tone="link">
            {t('post.pinned')}
          </Text>
        </View>
      )}

      <View style={styles.head}>
        <AuthorAvatar actor={author} />
        <View style={styles.names}>
          <View style={styles.nameLine}>
            <AuthorName actor={author} />
            <VerifiedMark actor={author} />
            <AuthorChip actor={author} />
            {note.length > 0 && <Text tone="muted">{note.join(' · ')}</Text>}
            {shownWall && (
              <>
                <Text tone="muted" accessibilityLabel={t(shownWall.type === 'group' ? 'post.inGroup' : 'post.onWallOf')}>
                  ▸
                </Text>
                <AuthorName actor={shownWall} />
                <VerifiedMark actor={shownWall} />
              </>
            )}
          </View>
          <View style={styles.detailLine}>
            {/* A screen reader goes from post to post by this heading. */}
            <Text size="tiny" tone="muted" accessibilityRole="header" style={styles.details}>
              {writtenBy?.visibleTo === 'members' && (
                <>
                  {t('post.writtenBy')} <NameInLine actor={writtenBy.actor} />
                  {' · '}
                </>
              )}
              <WhoAndWhen post={post} showHandle={showHandle} />
              {only && ` · ${only}`}
            </Text>
            {readers && (
              <View style={styles.audience}>
                <Icon name="lock" size={12} color="text-muted" />
                <Text size="tiny" tone="muted">
                  {readers}
                </Text>
              </View>
            )}
          </View>
        </View>
        {actions.length > 0 && <Menu label={t('post.menu')} items={actions} />}
      </View>

      <ModeratorsLine author={author} writtenBy={writtenBy} />
      {pinFailed && <Notice error>{t('post.pinFailed')}</Notice>}
      {deletion?.failed !== undefined && (
        <Notice error title={t('post.delete.failed')}>
          {deletion.failed}
        </Notice>
      )}

      <PostText content={post.content} />
      {post.sticker && <SentSticker item={post.sticker} />}
      {post.media.length > 0 && (
        <Gallery
          media={post.media}
          about={() => ({
            name: signedName(author),
            detail: [onOtherWall && actorName(wall), formatAgo(post.createdAt)].filter(Boolean).join(' · '),
            avatar: { actor: author },
            caption: postPlainText(post.content) || undefined,
          })}
        />
      )}
      {post.share && <SharedEmbed post={post.share.post} />}

      <View style={styles.foot}>
        <LikeButton post={post} />
        <FootButton
          icon={copied === 'done' ? 'check' : 'share'}
          label={t('post.share')}
          words={t(copied === 'done' ? 'share.copied' : 'post.share')}
          onPress={() => setSharing(true)}
        />
        <Menu
          label={t('post.share')}
          open={sharing}
          onOpenChange={setSharing}
          items={[{ id: 'copy', label: t('share.copyLink'), icon: 'link', onSelect: () => copy(post.url) }]}
        />
      </View>
      {copied === 'failed' && <Notice error>{t('share.copyFailed')}</Notice>}
    </Card>
  )
}

/** "@olena@example.org · 2 hours ago · edited": apart from the card, as the time in it changes by itself. */
function WhoAndWhen({ post, showHandle }: { post: Post; showHandle: boolean }) {
  const { t } = useTranslation()
  const time = useTimeAgo(post.createdAt)
  return [showHandle && post.author.type === 'person' && post.author.handle, time, post.editedAt && t('edit.edited')].filter(Boolean).join(' · ')
}

/** The heart and how many there are. A tap shows at once; what can't be saved goes back, and says so. */
function LikeButton({ post }: { post: Post }) {
  const { t } = useTranslation()
  const [last, keepLast] = useKept<{ of: Post; likes: Likes } | null>('likes', null)
  const known = last?.of === post ? last.likes : post.likes
  const { count, liked, failed, toggle } = useLike(post.id, known)
  const changed = count !== known.count || liked !== known.liked
  useEffect(() => {
    if (changed) keepLast({ of: post, likes: { count, liked } })
  })
  return (
    <>
      <FootButton
        icon="heart"
        label={`${t('post.like')}, ${t('post.likes', { count })}`}
        words={String(count)}
        tone="like"
        on={liked}
        onPress={toggle}
      />
      {failed && (
        <LiveText size="small" weight="medium" tone="like" style={{ flexShrink: 1 }}>
          {t('post.likeFailed')}
        </LiveText>
      )}
    </>
  )
}

type FootButtonProps = Pick<PressableProps, 'onPress'> & {
  icon: IconName
  /** What it does, for a screen reader. */
  label: string
  /** Beside the icon. */
  words: string
  tone?: 'muted' | 'like'
  /** For what is on or off: whether it is on. */
  on?: boolean
}

function FootButton({ icon, label, words, tone = 'muted', on, onPress }: FootButtonProps) {
  const styles = useStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={on === undefined ? undefined : { selected: on }}
      onPress={onPress}
      style={({ pressed }) => [styles.footButton, pressed && pressedStyle]}
    >
      <Icon name={icon} size={20} color={tone === 'like' ? 'like' : 'text-muted'} filled={on} />
      <Text size="small" tone={tone} style={styles.footWords}>
        {words}
      </Text>
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  card: { gap: 10, paddingBottom: space[1] },
  pinned: { borderColor: color['header-control'] },
  deleting: { opacity: 0.5 },
  pinLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: space[3] },
  names: { flex: 1, gap: 2 },
  nameLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6 },
  detailLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[2] },
  details: { flexShrink: 1 },
  audience: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[3], borderTopWidth: 1, borderColor: color.border },
  footButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: TOUCH,
    minWidth: TOUCH,
    paddingHorizontal: space[1],
    borderRadius: radius.sm,
  },
  footWords: { flexShrink: 1, fontVariant: ['tabular-nums'] },
}))
