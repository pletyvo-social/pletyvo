import { errorText } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { deleteRight, editWords, placeOf, POST_LIMITS, setPinned } from '@pletyvo/core/posts'
import { postPlainText, postSource } from '@pletyvo/core/postText'
import { useLike } from '@pletyvo/core/useLike'
import { actorName, signedName } from '@pletyvo/core/views'
import type { Post } from '@pletyvo/types'
import { type Ref, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableInstance, type PressableProps, type TextInstance, View, type ViewInstance } from 'react-native'
import { open } from '../../shell/open'
import { radius, space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ask } from '../../ui/ask'
import { AuthorAvatar, AuthorChip, AuthorName, ModeratorsLine, NameInLine, VerifiedMark } from '../../ui/AuthorMarks'
import { Button, pressedStyle } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { Icon, type IconName } from '../../ui/Icon'
import { useKept } from '../../ui/kept'
import { Menu, type MenuItem } from '../../ui/Menu'
import { Notice } from '../../ui/Notice'
import { useReveal } from '../../ui/PageScroll'
import { PostText } from '../../ui/PostText'
import { LiveText, Text } from '../../ui/Text'
import { useFormatAgo, useTimeAgo } from '../../ui/timeAgo'
import { spoken } from '../../ui/spoken'
import { useCopy } from '../../ui/useCopy'
import { useLead } from '../../ui/useLead'
import { Comments } from './Comments'
import { EditForm } from './EditForm'
import { Gallery } from './Gallery'
import { SentSticker } from './SentSticker'
import { SharedEmbed } from './SharedEmbed'
import { ShareSheet } from './ShareSheet'
import { useThread } from './threads'

type Props = {
  post: Post
  /** The wall whose posts are listed: the card then doesn't say that it is there. */
  wallHandle?: string | null
  /** The authors' addresses, where they aren't all of one person. */
  showHandle?: boolean
  /** Deletes the post; without it, that isn't offered. */
  onDelete?: (post: Post) => Promise<void>
  onPinChange?: (post: Post) => void
  /** What a screen reader comes to first in it. */
  start?: Ref<ViewInstance>
}

/** A post with all that one can do to it. */
export function PostCard({ post: given, wallHandle, showHandle = true, onDelete, onPinChange, start }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const formatAgo = useFormatAgo()
  const { profile: mine } = useMyProfile()
  /** As it was changed here, until the list brings a newer word of it. */
  const [changed, keepChanged] = useKept<{ of: Post; now: Post } | null>('changed', null)
  const post = changed?.of === given ? changed.now : given
  /** Its words as they are being changed; null while they aren't. */
  const [edited, keepEdited] = useKept<string | null>('edit', null)
  const [justOpened, setJustOpened] = useState(false)
  const before = postSource(post.content)
  const { copied, copy } = useCopy()
  const [choosing, setChoosing] = useState(false)
  const [sharing, setSharing] = useState(false)
  /** The share that was made from here: the list doesn't take that in. */
  const [shared, keepShared] = useKept<string | null>('shared', null)
  const [pinFailed, setPinFailed] = useKept('pin failed', false)
  /** What it came to here, until the list brings a newer word of it. */
  const [pin, keepPin] = useKept<{ of: Post; pinned: boolean } | null>('pin', null)
  const pinned = pin?.of === post ? pin.pinned : post.pinned
  const [deletion, setDeletion] = useKept<{ failed?: string } | null>('deletion', null)
  const deleting = deletion !== null && deletion.failed === undefined
  // A tap shows at once; what can't be saved goes back, and says so.
  const like = useLike(post.id, post.likes)
  const thread = useThread(post.id)
  /** Opened by a tap just now, and not before this row was used for another post. */
  const [asked, setAsked] = useState(false)
  /** Those that were added and deleted here, until the list brings a newer word of the post. */
  const [said, keepSaid] = useKept<{ of: Post; by: number } | null>('comments', null)
  const comments = Math.max(0, post.comments + (said?.of === post ? said.by : 0))
  const reveal = useReveal()
  const under = useRef<ViewInstance>(null)
  const toShow = useRef(false)
  const lead = useLead()
  const menu = useRef<PressableInstance>(null)
  const sharedWords = useRef<TextInstance>(null)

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

  function endEdit() {
    keepEdited(null)
    lead(() => menu.current)
  }

  async function saveWords(text: string) {
    keepChanged({ of: given, now: await editWords(post.id, text) })
    endEdit()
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
    ...(post.permissions.edit && edited === null
      ? [
          {
            id: 'edit',
            label: t('post.edit.action'),
            icon: 'pencil' as const,
            onSelect: () => {
              setJustOpened(true)
              keepEdited(before)
            },
          },
        ]
      : []),
    ...(right ? [{ id: 'delete', label: t('post.delete.action'), icon: 'trash' as const, onSelect: () => void remove() }] : []),
  ]

  const ways: MenuItem[] = [
    ...(post.permissions.share
      ? [{ id: 'wall', label: t('share.onWall'), icon: 'repost' as const, onSelect: () => setSharing(true) }]
      : []),
    { id: 'copy', label: t('share.copyLink'), icon: 'link', onSelect: () => copy(post.url) },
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
            <AuthorName ref={start} actor={author} />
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
        {actions.length > 0 && <Menu ref={menu} edge="end" label={t('post.menu')} items={actions} />}
      </View>

      <ModeratorsLine author={author} writtenBy={writtenBy} />
      {pinFailed && <Notice error>{t('post.pinFailed')}</Notice>}
      {deletion?.failed !== undefined && (
        <Notice error title={t('post.delete.failed')}>
          {deletion.failed}
        </Notice>
      )}

      {edited !== null ? (
        <EditForm
          before={before}
          text={edited}
          onChangeText={keepEdited}
          label={t('post.edit.label')}
          limit={POST_LIMITS.text}
          mayBeEmpty={post.media.length > 0 || post.share !== null || post.sticker != null}
          autoFocus={justOpened}
          onSave={saveWords}
          onCancel={endEdit}
        />
      ) : (
        <PostText content={post.content} />
      )}
      {post.sticker && <SentSticker item={post.sticker} mine={mine.handle === author.handle && !mine.admin} />}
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

      <View
        ref={under}
        testID="under"
        onLayout={() => {
          if (!toShow.current) return
          // Once more when they are there, which takes more room.
          toShow.current = (thread.comments?.status ?? 'loading') === 'loading'
          reveal(under.current)
        }}
      >
        <View testID="foot" style={styles.foot}>
          <FootButton
            icon="heart"
            label={`${t('post.like')}, ${t('post.likes', { count: like.count })}`}
            words={String(like.count)}
            tone="like"
            on={like.liked}
            onPress={like.toggle}
          />
          <FootButton
            icon="comment"
            label={t('post.comments', { count: comments })}
            words={t('post.comments', { count: comments })}
            expanded={thread.open}
            onPress={() => {
              setAsked(!thread.open)
              toShow.current = !thread.open
              thread.toggle()
            }}
          />
          <FootButton
            icon={copied === 'done' ? 'check' : 'share'}
            label={t('post.share')}
            words={t(copied === 'done' ? 'share.copied' : 'post.share')}
            onPress={() => setChoosing(true)}
          />
          <Menu label={t('post.share')} open={choosing} onOpenChange={setChoosing} items={ways} />
        </View>
        {/* The buttons have room of their own under them. */}
        <View style={styles.more}>
          {like.failed && (
            <LiveText size="small" weight="medium" tone="like">
              {t('post.likeFailed')}
            </LiveText>
          )}
          {copied === 'failed' && <Notice error>{t('share.copyFailed')}</Notice>}
          {shared !== null && (
            <View style={styles.shared}>
              <Icon name="check" size={16} color="link" />
              <View style={styles.sharedWords}>
                <LiveText ref={sharedWords} size="small">
                  {t('share.done')}
                </LiveText>
                <Button variant="quiet" size="sm" flush accessibilityRole="link" onPress={() => open(`/p/${shared}`)}>
                  {t('share.view')}
                </Button>
              </View>
            </View>
          )}
          {thread.open && (
            <Comments
              post={post}
              list={thread.comments}
              count={comments}
              onCountChange={(by) => keepSaid((now) => ({ of: post, by: (now?.of === post ? now.by : 0) + by }))}
              asked={asked}
            />
          )}
        </View>
      </View>
      {post.permissions.share && (
        <ShareSheet
          post={post}
          open={sharing}
          onClose={() => setSharing(false)}
          onShared={({ id }) => {
            keepShared(id)
            lead(() => sharedWords.current)
          }}
        />
      )}
    </Card>
  )
}

/** "@olena@example.org · 2 hours ago · edited": apart from the card, as the time in it changes by itself. */
function WhoAndWhen({ post, showHandle }: { post: Post; showHandle: boolean }) {
  const { t } = useTranslation()
  const time = useTimeAgo(post.createdAt)
  return [showHandle && post.author.type === 'person' && post.author.handle, time, post.editedAt && t('edit.edited')].filter(Boolean).join(' · ')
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
  /** For what shows more under it: whether that is there. */
  expanded?: boolean
}

function FootButton({ icon, label, words, tone = 'muted', on, expanded, onPress }: FootButtonProps) {
  const styles = useStyles()
  return (
    <Pressable
      {...spoken('button', { selected: on, expanded })}
      accessibilityLabel={label}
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
  more: { gap: 10 },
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
  shared: { flexDirection: 'row', alignItems: 'flex-start', gap: space[2] },
  sharedWords: { flex: 1, alignItems: 'flex-start' },
  // Its words begin where the sentence over it does.
  footWords: { flexShrink: 1, fontVariant: ['tabular-nums'] },
}))
