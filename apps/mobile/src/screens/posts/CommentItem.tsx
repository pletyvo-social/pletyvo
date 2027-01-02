import { COMMENT_LIMIT } from '@pletyvo/core/comments'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { editWords } from '@pletyvo/core/posts'
import { postPlainText, postSource } from '@pletyvo/core/postText'
import { useLike } from '@pletyvo/core/useLike'
import { useReactions } from '@pletyvo/core/useReactions'
import { serverOf, signedName } from '@pletyvo/core/views'
import type { Comment } from '@pletyvo/types'
import { type Ref, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableInstance, View, type ViewInstance } from 'react-native'
import { useLow } from '../../theme/growth'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { AuthorAvatar, AuthorChip, AuthorName, ModeratorsLine, NameInLine } from '../../ui/AuthorMarks'
import { IconButton, IN_LINE, pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { useKept } from '../../ui/kept'
import { Menu, type MenuItem } from '../../ui/Menu'
import { PostText } from '../../ui/PostText'
import { ReactionChips } from '../../ui/Reactions'
import { ReactionSheet } from '../../ui/ReactionSheet'
import { LiveText, Text } from '../../ui/Text'
import { useFormatAgo, useTimeAgo } from '../../ui/timeAgo'
import { useLead } from '../../ui/useLead'
import { EditForm } from './EditForm'
import { Gallery } from './Gallery'
import { SentSticker } from './SentSticker'
import { WhoReacted } from './WhoReacted'

type Props = {
  comment: Comment
  /** Whether reactions are taken here. */
  canReact: boolean
  /** Someone was led to it: it is marked for a moment. */
  marked: boolean
  /** It was to be deleted, and could not be. */
  notDeleted: boolean
  /** Leads to the comment that it answers; undefined when that isn't in the list. */
  onShowAnswered?: () => void
  /** Starts an answer to it; undefined where nobody may comment. */
  onReply?: () => void
  onEdited: (now: Comment) => void
  onDelete: () => void
  /** What a screen reader comes to first in it. */
  start?: Ref<ViewInstance>
  ref?: Ref<ViewInstance>
}

/** One comment, with all that one can do to it. */
export function CommentItem({ comment, canReact, marked, notDeleted, onShowAnswered, onReply, onEdited, onDelete, start, ref }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { minHeight, hitSlop } = useLow()
  const formatAgo = useFormatAgo()
  const { profile: mine } = useMyProfile()
  const { id, author, content, media, permissions, replyTo, sticker, writtenBy } = comment
  const name = signedName(author)
  const server = author.type === 'person' ? serverOf(author.handle) : undefined
  const like = useLike(id, comment.likes)
  const reactions = useReactions(id, comment.reactions.items)
  const [picking, setPicking] = useState(false)
  const [asking, setAsking] = useState(false)
  /** The words as they are being changed; null while they aren't. */
  const [edited, keepEdited] = useKept<string | null>(`edit ${id}`, null)
  const [justOpened, setJustOpened] = useState(false)
  const before = postSource(content)
  const lead = useLead()
  const menu = useRef<PressableInstance>(null)
  const smile = useRef<PressableInstance>(null)

  function endEdit() {
    keepEdited(null)
    lead(() => menu.current)
  }

  async function save(text: string) {
    const { content, editedAt } = await editWords(id, text)
    onEdited({ ...comment, content, editedAt })
    endEdit()
  }

  function toggle(emoji: string) {
    reactions.set(emoji)
    // One that nobody else gave goes with the tap.
    const last = reactions.items.some((each) => each.emoji === emoji && each.mine && each.count === 1)
    if (last) lead(() => smile.current)
  }

  const actions: MenuItem[] = [
    ...(permissions.edit && edited === null
      ? [
          {
            id: 'edit',
            label: t('comments.edit.action'),
            icon: 'pencil' as const,
            onSelect: () => {
              setJustOpened(true)
              keepEdited(before)
            },
          },
        ]
      : []),
    ...(permissions.delete ? [{ id: 'delete', label: t('comments.delete.action'), icon: 'trash' as const, onSelect: onDelete }] : []),
  ]

  return (
    <View ref={ref} testID="comment" style={styles.item}>
      <AuthorAvatar actor={author} size={32} />
      <View style={styles.body}>
        <View style={[styles.bubble, marked && styles.marked, edited !== null && styles.wide]}>
          <View style={styles.byline}>
            <AuthorName ref={start} actor={author} size="small" />
            <AuthorChip actor={author} />
            {server && (
              <Text size="tiny" tone="muted">
                {server}
              </Text>
            )}
          </View>
          {replyTo && <Answers name={signedName(replyTo.author)} onPress={onShowAnswered} />}
          {edited !== null ? (
            <EditForm
              before={before}
              text={edited}
              onChangeText={keepEdited}
              label={t('comments.edit.label')}
              limit={COMMENT_LIMIT}
              mayBeEmpty={media.length > 0}
              autoFocus={justOpened}
              onSave={save}
              onCancel={endEdit}
            />
          ) : (
            <PostText content={content} />
          )}
        </View>
        {sticker && <SentSticker item={sticker} size={120} mine={mine.handle === author.handle && !mine.admin} />}
        {!sticker && !content && media.length === 0 && (
          <Text size="small" tone="muted">
            {t('stickers.removed')}
          </Text>
        )}
        {media.length > 0 && (
          <View style={styles.gallery}>
            <Gallery
              size="sm"
              media={media}
              about={() => ({ name, detail: formatAgo(comment.createdAt), avatar: { actor: author }, caption: postPlainText(content) || undefined })}
            />
          </View>
        )}
        <ModeratorsLine author={author} writtenBy={writtenBy} />
        <ReactionChips items={reactions.items} onToggle={canReact ? toggle : undefined} onWho={() => setAsking(true)} />
        <View style={styles.foot}>
          <Text size="tiny" tone="muted" style={styles.when}>
            {writtenBy?.visibleTo === 'members' && (
              <>
                {t('post.writtenBy')} <NameInLine actor={writtenBy.actor} />
                {' · '}
              </>
            )}
            <When comment={comment} />
          </Text>
          <View style={styles.actions}>
            {onReply && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('comments.reply.actionOf', { name })}
                onPress={onReply}
                hitSlop={{ ...hitSlop, left: IN_LINE }}
                style={({ pressed }) => [styles.action, styles.first, { minHeight }, pressed && pressedStyle]}
              >
                <Text size="small" weight="medium" tone="muted">
                  {t('comments.reply.action')}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t('post.like')}, ${t('post.likes', { count: like.count })}`}
              accessibilityState={{ selected: like.liked }}
              onPress={like.toggle}
              hitSlop={onReply ? hitSlop : { ...hitSlop, left: IN_LINE }}
              style={({ pressed }) => [styles.action, !onReply && styles.first, { minHeight }, pressed && pressedStyle]}
            >
              <Icon name="heart" size={18} color={like.liked ? 'like' : 'text-muted'} filled={like.liked} />
              {like.count > 0 && (
                <Text size="small" tone={like.liked ? 'like' : 'muted'} style={styles.count}>
                  {like.count}
                </Text>
              )}
            </Pressable>
            {canReact && (
              <IconButton ref={smile} icon="smile" size={18} narrow color="text-muted" label={t('comments.react')} onPress={() => setPicking(true)} />
            )}
            {actions.length > 0 && <Menu ref={menu} small label={t('phone.commentActions', { name })} items={actions} />}
          </View>
        </View>
        {(like.failed || reactions.failed) && (
          <LiveText size="small" weight="medium" tone="like">
            {t(like.failed ? 'post.likeFailed' : 'comments.reactFailed')}
          </LiveText>
        )}
        {notDeleted && (
          <LiveText size="small" weight="medium" tone="like">
            {t('comments.delete.failed')}
          </LiveText>
        )}
      </View>
      <ReactionSheet open={picking} current={reactions.mine} onPick={reactions.set} onClose={() => setPicking(false)} />
      <WhoReacted commentId={id} open={asking} onClose={() => setAsking(false)} />
    </View>
  )
}

/** Whom the comment answers. */
function Answers({ name, onPress }: { name: string; onPress?: () => void }) {
  const { t } = useTranslation()
  const words = t('comments.reply.to', { name })
  if (!onPress) {
    return (
      <Text size="tiny" tone="muted">
        {words}
      </Text>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={words}
      onPress={onPress}
      hitSlop={{ top: 4, bottom: 8, left: 8, right: 24 }}
      style={({ pressed }) => pressed && pressedStyle}
    >
      <Text size="tiny" weight="medium" tone="link">
        {words}
      </Text>
    </Pressable>
  )
}

/** "2 hours ago · edited": apart from the comment, as the time in it changes by itself. */
function When({ comment }: { comment: Comment }) {
  const { t } = useTranslation()
  const time = useTimeAgo(comment.createdAt)
  return comment.editedAt ? `${time} · ${t('edit.edited')}` : time
}

const useStyles = themed((color) => ({
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: space[2] },
  body: { flex: 1, gap: space[1] },
  bubble: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 2,
    paddingVertical: space[2],
    paddingHorizontal: space[3],
    borderRadius: radius.md,
    borderCurve: 'continuous',
    backgroundColor: color['surface-muted'],
  },
  marked: { backgroundColor: color.selected },
  wide: { alignSelf: 'stretch' },
  byline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6 },
  gallery: { width: '100%', maxWidth: 360, gap: space[1] },
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 2 * IN_LINE },
  // They stay together: where the time leaves too little room, all of them go under it.
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', maxWidth: '100%' },
  when: { flexShrink: 1 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[1], paddingHorizontal: IN_LINE },
  first: { paddingLeft: 0 },
  count: { fontVariant: ['tabular-nums'] },
}))
